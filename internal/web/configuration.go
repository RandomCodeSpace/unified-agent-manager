package web

import (
	"net/http"
	"os"
	"path/filepath"
)

const maxConfigurationFiles = 128

type configurationScope struct {
	base      string
	home      string
	projectID string
	global    bool
}

func (m *Manager) configurationScope(projectID string) (configurationScope, error) {
	if projectID != "" {
		m.mu.Lock()
		defer m.mu.Unlock()
		p := m.projects[projectID]
		if p == nil {
			return configurationScope{}, newError(http.StatusNotFound, "project not found")
		}
		return configurationScope{base: p.Dir, projectID: projectID}, nil
	}
	home, _ := m.userHomeDir()
	base, err := m.copilotHomeDir()
	if err != nil {
		return configurationScope{}, err
	}
	return configurationScope{base: base, home: home, global: true}, nil
}

// copilotHomeDir is the Copilot CLI's home: COPILOT_HOME, else ~/.copilot.
func (m *Manager) copilotHomeDir() (string, error) {
	home, homeErr := m.userHomeDir()
	base := m.copilotHome
	if base == "" {
		if m.homeDir != "" {
			base = filepath.Join(m.homeDir, ".copilot")
		} else if base = os.Getenv("COPILOT_HOME"); base == "" {
			if homeErr != nil {
				return "", newError(http.StatusInternalServerError, "service home is unavailable")
			}
			base = filepath.Join(home, ".copilot")
		}
	}
	if !filepath.IsAbs(base) {
		return "", newError(http.StatusConflict, "COPILOT_HOME must be an absolute directory")
	}
	return filepath.Clean(base), nil
}
