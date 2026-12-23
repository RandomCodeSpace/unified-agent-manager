package store

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/log"
)

// unreadable is an entry of a saved list that this version cannot use: a
// newer version wrote it, or a hand edit broke it. The app never sees it, and
// every save writes it back as the file had it, so the version that wrote it
// finds it again.
type unreadable struct {
	// what names the list's entries to the owner.
	what string
	// path is the list, as keys from the top of the file: an array when item
	// is set, else an object that has the entry under key.
	path []string
	item bool
	key  string
	raw  json.RawMessage
}

// Unreadable counts the entries of the list at path this version cannot use.
func (c Config) Unreadable(path ...string) int {
	n := 0
	for _, u := range c.unreadable {
		if slices.Equal(u.path, path) {
			n++
		}
	}
	return n
}

// HasUnreadable reports whether the object at path has an entry under key this
// version cannot use.
func (c *Config) HasUnreadable(key string, path ...string) bool {
	return slices.ContainsFunc(c.unreadable, func(u unreadable) bool { return !u.item && u.key == key && slices.Equal(u.path, path) })
}

// StripUnreadableKeys puts sealed in place of the saved API key of every
// custom model this version cannot use, for a copy that must not carry keys.
// A model without one, null or empty, stays as it is.
func (c *Config) StripUnreadableKeys(sealed string) {
	c.unreadable = slices.Clone(c.unreadable)
	for i, u := range c.unreadable {
		var model map[string]json.RawMessage
		if u.what != "custom model" || json.Unmarshal(u.raw, &model) != nil {
			continue
		}
		if key := string(model["api_key"]); key == "" || key == "null" || key == `""` {
			continue
		}
		model["api_key"] = jsonString(sealed)
		c.unreadable[i].raw, _ = json.Marshal(model)
	}
}

// SetUnreadableAside moves the entries of cfg this version cannot use out of
// its lists, as a load does. data is what cfg was decoded from.
func SetUnreadableAside(cfg *Config, data []byte) { setUnreadableAside(cfg, data, nil) }

// setUnreadableAside is SetUnreadableAside with first, when not nil, saying
// whether an entry is new to the log.
func setUnreadableAside(cfg *Config, data []byte, first func(string) bool) {
	a := &aside{data: data, first: first}
	dropInvalidProjects(cfg, a)
	dropInvalidRoutines(cfg, a)
	dropInvalidMessagePairs(cfg, a)
	dropInvalidBranches(cfg, a)
	cleanHiddenModels(&cfg.WebSettings, a)
	cleanTitleModels(&cfg.WebSettings, a)
	cleanCustomModels(&cfg.WebSettings, a)
	cleanTrustedDomains(&cfg.WebSettings, a)
	cfg.unreadable = a.kept
}

// unreadableText counts what a load set aside, for the owner: "1 routine and
// 2 custom models", "" for nothing.
func (c Config) unreadableText() string {
	var order []string
	count := map[string]int{}
	for _, u := range c.unreadable {
		if count[u.what]++; count[u.what] == 1 {
			order = append(order, u.what)
		}
	}
	slices.Sort(order)
	for i, what := range order {
		n := count[what]
		if n != 1 {
			what += "s"
		}
		order[i] = fmt.Sprintf("%d %s", n, what)
	}
	if n := len(order); n > 1 {
		return strings.Join(order[:n-1], ", ") + " and " + order[n-1]
	}
	return strings.Join(order, "")
}

// Unreadable counts, for the owner, the saved entries this version cannot use
// and keeps as they are; "" when there are none.
func (s *Store) Unreadable() string {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.unreadable
}

// firstUnreadable reports whether this Store has not logged entry before: a
// load, and every save, sets the same entries aside again.
func (s *Store) firstUnreadable(entry string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.noted[entry] {
		return false
	}
	if s.noted == nil {
		s.noted = map[string]bool{}
	}
	s.noted[entry] = true
	return true
}

// aside collects the entries a load sets aside from the Config decoded from
// data.
type aside struct {
	data  []byte
	first func(string) bool
	lists *rawLists
	kept  []unreadable
}

// rawLists are the lists whose entries are more than a string.
type rawLists struct {
	WebProjects     map[string]json.RawMessage `json:"web_projects"`
	WebRoutines     map[string]json.RawMessage `json:"web_routines"`
	WebMessagePairs map[string]json.RawMessage `json:"web_message_pairs"`
	WebSettings     struct {
		CustomModels []json.RawMessage `json:"custom_models"`
	} `json:"web_settings"`
}

// raw is the lists as the file has them, decoded the first time one is needed.
func (a *aside) raw() *rawLists {
	if a.lists == nil {
		a.lists = &rawLists{}
		_ = json.Unmarshal(a.data, a.lists) // data decoded as a Config before.
	}
	return a.lists
}

// keep sets aside the entry raw, under key in the object at path.
func (a *aside) keep(what, reason string, raw json.RawMessage, key string, path ...string) {
	a.add(reason, unreadable{what: what, path: path, key: key, raw: raw})
}

// keepItem sets aside the entry raw of the array at path.
func (a *aside) keepItem(what, reason string, raw json.RawMessage, path ...string) {
	a.add(reason, unreadable{what: what, path: path, item: true, raw: raw})
}

func (a *aside) add(reason string, u unreadable) {
	a.kept = append(a.kept, u)
	same, _ := json.Marshal(u.raw) // without the white space, which a save changes
	if a.first == nil || a.first(u.what+"\x00"+u.key+"\x00"+string(same)) {
		log.Warn("a saved entry cannot be used by this version; it stays in the file as it is", "entry", u.what, "key", u.key, "reason", reason)
	}
}

func jsonString(s string) json.RawMessage {
	raw, _ := json.Marshal(s) // a string always encodes
	return raw
}

// putUnreadableBack adds the entries set aside to the encoded Config base. An
// entry whose key, or in an array whose itemID, is in use again stays out: the
// owner made a new one.
func putUnreadableBack(base []byte, entries []unreadable) ([]byte, error) {
	if len(entries) == 0 {
		return base, nil
	}
	var top map[string]json.RawMessage
	if err := json.Unmarshal(base, &top); err != nil {
		return nil, err
	}
	for _, u := range entries {
		list, err := putEntry(top[u.path[0]], u.path[1:], u)
		if err != nil {
			return nil, err
		}
		top[u.path[0]] = list
	}
	return json.Marshal(top)
}

// putEntry returns container, JSON or nil, with u in the list at path in it.
func putEntry(container json.RawMessage, path []string, u unreadable) (json.RawMessage, error) {
	if len(path) == 0 && u.item {
		var list []json.RawMessage
		if container != nil {
			if err := json.Unmarshal(container, &list); err != nil {
				return nil, err
			}
		}
		id := itemID(u.raw)
		if slices.ContainsFunc(list, func(raw json.RawMessage) bool { return itemID(raw) == id }) {
			return container, nil
		}
		return json.Marshal(append(list, u.raw))
	}
	entries := map[string]json.RawMessage{}
	if container != nil {
		if err := json.Unmarshal(container, &entries); err != nil {
			return nil, err
		}
	}
	if len(path) == 0 {
		if _, used := entries[u.key]; !used {
			entries[u.key] = u.raw
		}
		return json.Marshal(entries)
	}
	list, err := putEntry(entries[path[0]], path[1:], u)
	if err != nil {
		return nil, err
	}
	entries[path[0]] = list
	return json.Marshal(entries)
}

// itemID is what makes an entry of an array the same one as another: the name
// and model ID of a custom model, else the text.
func itemID(raw json.RawMessage) string {
	var model struct {
		Name    string `json:"name"`
		ModelID string `json:"model_id"`
	}
	if json.Unmarshal(raw, &model) == nil {
		return model.Name + "\x00" + model.ModelID
	}
	var text string
	_ = json.Unmarshal(raw, &text)
	return text
}
