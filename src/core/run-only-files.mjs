export const RUN_ONLY = ':(icase)*worcatmp*';
export const RUN_ONLY_EXCLUDE = ':(exclude,icase)*worcatmp*';

export const isRunOnly = (rel) => String(rel).toLowerCase().includes('worcatmp');
