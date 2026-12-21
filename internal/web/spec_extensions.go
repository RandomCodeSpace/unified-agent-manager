package web

import (
	"context"
	"net/http"
	"slices"
	"sync"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/spectools"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/store"
)

// SpecExtensions is the Spec Kit extensions Settings · SDD lists: the
// specify CLI's built-ins and the org catalogs' entries, and the Projects
// that can install them. Found is false when specify is not on UAM's PATH
// or the Spec Kit and OpenSpec switch is off; nothing is read then.
type SpecExtensions struct {
	Found      bool                   `json:"found"`
	Catalogs   []spectools.Catalog    `json:"catalogs"`
	Extensions []SpecExtension        `json:"extensions"`
	Projects   []SpecExtensionProject `json:"projects"`
	Note       string                 `json:"note"`
}

// SpecExtension is one listed extension with the Projects it is installed
// in. InstalledVersion is the version installed in the Project the list
// was asked for, "" when none was asked for or it is not installed there.
type SpecExtension struct {
	spectools.Extension
	InstalledIn      []string `json:"installed_in"`
	InstalledVersion string   `json:"installed_version"`
}

// SpecExtensionProject is a Project the list covers. One without Spec Kit
// cannot install extensions. Suggested counts the extensions suggested for
// it at the last check for this catalog content, less the installed and
// dismissed ones; nil while suggestions are off or before a check.
type SpecExtensionProject struct {
	ID        string `json:"id"`
	Name      string `json:"name"`
	SpecKit   bool   `json:"speckit"`
	Installed int    `json:"installed"`
	Suggested *int   `json:"suggested,omitempty"`
}

// SpecExtensionAction is a POST to a Project's spec/extensions: install
// extension ID from Source (spectools.SourceBuiltin or a catalog name), at
// Version when given, or remove it.
type SpecExtensionAction struct {
	Action  string `json:"action"`
	ID      string `json:"id"`
	Version string `json:"version,omitempty"`
	Source  string `json:"source,omitempty"`
}

func (s *Server) handleSpecExtensions(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	respond(w, http.StatusOK)(s.m.SpecExtensions(r.Context(), q.Get("project"), q.Get("refresh") == "1"))
}

func (s *Server) handleProjectSpecExtension(w http.ResponseWriter, r *http.Request) {
	var body SpecExtensionAction
	if !decodeBody(w, r, &body) {
		return
	}
	respond(w, http.StatusOK)(s.m.ChangeSpecExtension(r.PathValue("id"), body))
}

// specifyPath is where specify is on UAM's PATH, "" when it is not.
func specifyPath() string {
	p, err := specLookPath(spectools.CLIName(spectools.SpecKit))
	if err != nil {
		return ""
	}
	return p
}

// SpecExtensions lists the extensions every Project but No Project can
// install, with where each is installed; project, when set, also fills
// each one's installed version there. refresh reads the built-ins and the
// org catalogs again.
func (m *Manager) SpecExtensions(ctx context.Context, project string, refresh bool) (SpecExtensions, error) {
	m.mu.Lock()
	settings, source, suggest := m.settings, m.settings.SDDSpecKitCatalogs, m.settings.SDDSuggestExtensions
	all := m.projectsLocked()
	m.mu.Unlock()
	projects := slices.DeleteFunc(all, func(p Project) bool { return p.Scratch })
	if project != "" && !slices.ContainsFunc(projects, func(p Project) bool { return p.ID == project }) {
		return SpecExtensions{}, errProjectNotFound
	}
	out := SpecExtensions{Catalogs: []spectools.Catalog{}, Extensions: []SpecExtension{}, Projects: []SpecExtensionProject{}}
	if !settings.specEnabled(spectools.SpecKit) {
		out.Note = "Spec Kit and OpenSpec are off in Settings"
		if settings.SpecTools {
			out.Note = "Spec Kit is off in Settings"
		}
		return out, nil
	}
	installed := make([][]spectools.InstalledExtension, len(projects))
	for i, p := range projects {
		var speckit bool
		speckit, installed[i] = spectools.InstalledExtensions(m.specKitDirFor(p))
		out.Projects = append(out.Projects, SpecExtensionProject{ID: p.ID, Name: p.Name, SpecKit: speckit, Installed: len(installed[i])})
	}
	specify := specifyPath()
	if specify == "" {
		return out, nil
	}
	list := m.specExtensions.List(ctx, specify, source, refresh, specTransport)
	out.Found, out.Note = true, list.Note
	out.Catalogs = append(out.Catalogs, list.Catalogs...)
	for _, e := range list.Extensions {
		row := SpecExtension{Extension: e, InstalledIn: []string{}}
		for i, p := range projects {
			j := slices.IndexFunc(installed[i], func(x spectools.InstalledExtension) bool { return x.ID == e.ID })
			if j < 0 {
				continue
			}
			row.InstalledIn = append(row.InstalledIn, p.ID)
			if p.ID == project {
				row.InstalledVersion = installed[i][j].Version
			}
		}
		out.Extensions = append(out.Extensions, row)
	}
	if suggest {
		for i, p := range projects {
			rec := p.specSuggest
			if !out.Projects[i].SpecKit || rec == nil || rec.CheckedAt.IsZero() {
				continue
			}
			if hash, _ := catalogContent(list, rec.Sources); rec.Catalog != hash {
				continue
			}
			n := 0
			for _, r := range rec.Ranked {
				if !slices.ContainsFunc(rec.Dismissed, func(x store.WebSpecSuggestion) bool { return isExt(x, r.Source, r.ID) }) && !slices.ContainsFunc(installed[i], func(x spectools.InstalledExtension) bool { return x.ID == r.ID }) {
					n++
				}
			}
			out.Projects[i].Suggested = &n
		}
	}
	return out, nil
}

// ChangeSpecExtension installs or removes a Spec Kit extension in Project
// id's folder and returns how the command ended and the Project's spec
// state. It refuses the checks setup refuses (specSetupDir), a Project
// without Spec Kit, specify missing from PATH, an install of an extension
// not listed from that source, not installable or already installed, and a
// remove of one not installed. It runs under the Project's setup lock and
// checks the folder again just before the command runs.
func (m *Manager) ChangeSpecExtension(id string, in SpecExtensionAction) (SpecSetupResult, error) {
	switch {
	case in.Action != "install" && in.Action != "remove":
		return SpecSetupResult{}, newError(http.StatusBadRequest, "action must be install or remove")
	case !spectools.ValidExtensionID(in.ID):
		return SpecSetupResult{}, newError(http.StatusBadRequest, "not a valid extension id")
	}
	if _, err := m.specSetupDir(id, spectools.SpecKit); err != nil {
		return SpecSetupResult{}, err
	}
	lock, _ := m.specSetups.LoadOrStore(id, new(sync.Mutex))
	lock.(*sync.Mutex).Lock()
	defer lock.(*sync.Mutex).Unlock()
	dir, err := m.specSetupDir(id, spectools.SpecKit)
	if err != nil {
		return SpecSetupResult{}, err
	}
	r, err := m.projectSpecs(id)
	if err != nil {
		return SpecSetupResult{}, err
	}
	if r != nil {
		dir = specsOf(r).Dir
	}
	speckit, installed := spectools.InstalledExtensions(dir)
	specify := specifyPath()
	isInstalled := slices.ContainsFunc(installed, func(x spectools.InstalledExtension) bool { return x.ID == in.ID })
	switch {
	case !speckit:
		return SpecSetupResult{}, newError(http.StatusConflict, "Spec Kit is not set up in this Project")
	case specify == "":
		return SpecSetupResult{}, newError(http.StatusConflict, "specify is not on UAM's PATH")
	case in.Action == "remove" && !isInstalled:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is not installed in this Project", in.ID)
	case in.Action == "install" && isInstalled:
		return SpecSetupResult{}, newError(http.StatusConflict, "%s is already installed in this Project", in.ID)
	}
	m.mu.Lock()
	catalogs := m.settings.SDDSpecKitCatalogs
	m.mu.Unlock()
	var ext spectools.Extension
	if in.Action == "install" {
		if ext, err = m.listedExtension(specify, catalogs, in); err != nil {
			return SpecSetupResult{}, err
		}
	}
	// The Project, the switch, the service, the folder and the catalogs
	// setting may have changed while the catalogs loaded.
	if _, err := m.specSetupDir(id, spectools.SpecKit); err != nil {
		return SpecSetupResult{}, err
	}
	m.mu.Lock()
	changed := m.settings.SDDSpecKitCatalogs != catalogs
	m.mu.Unlock()
	if changed {
		return SpecSetupResult{}, newError(http.StatusConflict, "the Extension catalogs setting changed; try again")
	}
	// The specs repo is checked again just before specify runs in it.
	if r != nil {
		again, err := m.projectSpecs(id)
		if err != nil {
			return SpecSetupResult{}, err
		}
		if again == nil || *again != *r {
			return SpecSetupResult{}, newError(http.StatusConflict, "the specs repo changed; try again")
		}
		if err := sameSpecDir(dir); err != nil {
			return SpecSetupResult{}, newError(http.StatusConflict, "the specs repo cannot be used: %s", err.Error())
		}
	}
	// The service's context: a change the owner confirmed finishes even
	// when the page closes.
	var res spectools.SetupResult
	if in.Action == "install" {
		res, err = spectools.InstallExtension(m.ctx, dir, ext, specExec)
	} else {
		res, err = spectools.RemoveExtension(m.ctx, dir, in.ID, specExec)
	}
	if err != nil {
		return SpecSetupResult{}, err
	}
	state, err := m.ProjectSpec(id)
	return SpecSetupResult{SetupResult: res, State: state}, err
}

// listedExtension is extension in.ID from in.Source as the list of the
// catalogs file at source has it, refused when it is missing, cannot be
// installed or the list now has another version than in.Version.
func (m *Manager) listedExtension(specify, source string, in SpecExtensionAction) (spectools.Extension, error) {
	list := m.specExtensions.List(m.ctx, specify, source, false, specTransport)
	i := slices.IndexFunc(list.Extensions, func(e spectools.Extension) bool { return e.ID == in.ID && e.Source == in.Source })
	if i < 0 {
		return spectools.Extension{}, newError(http.StatusBadRequest, "no extension %s in %s", in.ID, in.Source)
	}
	e := list.Extensions[i]
	switch {
	case !e.Installable:
		return e, newError(http.StatusConflict, "%s allows search only", e.Source)
	case in.Version != "" && in.Version != e.Version:
		return e, newError(http.StatusConflict, "%s now lists version %s of %s", e.Source, e.Version, e.ID)
	}
	return e, nil
}
