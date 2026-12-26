export const isChangedMember = (m) => m.affected !== false && (m.state !== 'no-branch' || m.workMode === 'folder');
