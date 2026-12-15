package web

import (
	"context"
	"slices"

	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi"
	"github.com/RandomCodeSpace/unified-agent-manager/internal/agentapi/agenttest"
)

type configurationProvider struct {
	*agenttest.Provider
	skills, agents        agentapi.ConfigurationCatalog
	hooks, instructions   agentapi.ConfigurationCatalog
	skillsErr, agentsErr  error
	hooksErr              error
	projects, directories [][]string
}

func (p *configurationProvider) DiscoverSkills(_ context.Context, projects, directories []string) (agentapi.ConfigurationCatalog, error) {
	p.projects = append(p.projects, slices.Clone(projects))
	p.directories = append(p.directories, slices.Clone(directories))
	return p.skills, p.skillsErr
}
func (p *configurationProvider) DiscoverAgents(_ context.Context, projects []string) (agentapi.ConfigurationCatalog, error) {
	p.projects = append(p.projects, slices.Clone(projects))
	return p.agents, p.agentsErr
}
func (p *configurationProvider) DiscoverHooks(_ context.Context, projects []string) (agentapi.ConfigurationCatalog, error) {
	p.projects = append(p.projects, slices.Clone(projects))
	return p.hooks, p.hooksErr
}
func (p *configurationProvider) DiscoverInstructions(_ context.Context, projects []string) (agentapi.ConfigurationCatalog, error) {
	p.projects = append(p.projects, slices.Clone(projects))
	return p.instructions, nil
}
func attachConfigurationProvider(m *Manager, p *configurationProvider) {
	m.ctx = context.Background()
	m.order = []string{"fake"}
	m.providers = map[string]agentapi.Provider{"fake": p}
	m.infos = map[string]ProviderInfo{"fake": {Available: true}}
}
