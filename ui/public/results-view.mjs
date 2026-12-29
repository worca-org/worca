export function workflowPickerLabel(wf, enabledPluginNames = []) {
  const origin = String(wf?.origin || '');
  if (!origin.startsWith('plugin:')) return wf?.name || '';
  const plugin = origin.slice('plugin:'.length);
  const disabled = Array.isArray(enabledPluginNames) && !enabledPluginNames.includes(plugin);
  return `${wf.name} [plugin: ${plugin}${disabled ? ', disabled' : ''}]`;
}
