export const RUN_ONLY = ':(icase)*worcatmp*';
export const RUN_ONLY_EXCLUDE = ':(exclude,icase)*worcatmp*';

export const isRunOnly = (rel) => String(rel).toLowerCase().includes('worcatmp');

export const runOnlyBut = (files) => [RUN_ONLY, ...[...files].map((p) => `:(exclude,literal)${p}`)];

export const hiddenChangesText = (names) => `Worca's diff leaves out the changes to ${names.map((p) => `\`${p}\``).join(', ')}: \`worcatmp\` in a name marks a temporary file, but the project already has ${names.length === 1 ? 'this one' : 'these'}`;
