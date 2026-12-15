package web

import "slices"

func (m *Manager) configurationModelKeyPresentLocked(id string) bool {
	return !slices.ContainsFunc(m.settings.CustomModels, func(model CustomModel) bool {
		return model.Name+"/"+model.ModelID == id && !model.KeyPresent
	})
}
