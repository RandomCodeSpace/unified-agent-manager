package web

import (
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
)

// configurationDiscoverer returns the first available provider with native
// discovery, the skill directories Tasks use, and scope's project paths.
func (m *Manager) configurationDiscoverer(scope configurationScope) (agentapi.ConfigurationDiscoverer, []string, []string) {
	m.mu.Lock()
	defer m.mu.Unlock()
	var projectPaths []string
	if !scope.global {
		projectPaths = []string{scope.base}
	}
	for _, name := range m.order {
		if m.infos[name].Available {
			if c, ok := m.providers[name].(agentapi.ConfigurationDiscoverer); ok {
				return c, slices.Clone(m.skillDirs), projectPaths
			}
		}
	}
	return nil, nil, projectPaths
}
