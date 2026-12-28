export const IMAGES_MAX_PROMPT = 4000;

export const IMAGE_SHAPES = Object.freeze(['wide', 'tall', 'square']);

export const IMAGE_SIZE = Object.freeze({ wide: '1536x1024', tall: '1024x1536', square: '1024x1024' });

export const IMAGE_ASPECT = Object.freeze({ wide: '3:2', tall: '2:3', square: '1:1' });

const preset = (p) => Object.freeze({ ...p, models: Object.freeze([...(p.models || [])]), extra: Object.freeze({ ...p.extra }) });

export const IMAGE_SERVICES = Object.freeze({
  openai: preset({ id: 'openai', label: 'OpenAI', baseUrl: 'https://api.openai.com/v1', path: '/images/generations', model: 'gpt-image-2.6-flare', models: ['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-sunburst', 'gpt-image-2.5-flare'], price: 0.04, sizeMode: 'size', extra: { quality: 'medium' }, responseFormat: null }),
  xai: preset({ id: 'xai', label: 'xAI', baseUrl: 'https://api.x.ai/v1', path: '/images/generations', model: 'grok-imagine-image-2.0', models: ['grok-imagine-image-2.0', 'grok-imagine-image'], price: 0.04, sizeMode: 'aspect', extra: {}, responseFormat: 'b64_json' }),
  openrouter: preset({ id: 'openrouter', label: 'OpenRouter', baseUrl: 'https://openrouter.ai/api/v1', path: '/images', model: '', models: ['google/gemini-nano-banana-2.1', 'google/gemini-3.1-flash-lite-image', 'google/gemini-3.1-flash-image', 'google/gemini-3-pro-image', 'openai/gpt-5.4-image-2', 'google/gemini-2.5-flash-image'], price: 0.05, sizeMode: 'size', extra: {}, responseFormat: null }),
  other: preset({ id: 'other', label: 'Other (OpenAI-compatible)', baseUrl: '', path: '/images/generations', model: '', models: [], price: null, sizeMode: 'size', extra: {}, responseFormat: null }),
});

export function pictureSeconds(ms) {
  return Math.max(1, Math.round(ms / 1000));
}

export function originOf(url) {
  try { return new URL(String(url)).origin; } catch { return ''; }
}
