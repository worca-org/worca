import { createMarketplacePage } from './page.mjs';
import { browseTab, browseAction } from './browse.mjs';
import { createInstallSheet } from './install-sheet.mjs';
import { createInstalledTab } from './installed.mjs';
import { createManageSheet } from './manage-sheet.mjs';
import { createUpdateReview } from './update-sheet.mjs';
import { createMarketplacesTab } from './marketplaces-tab.mjs';
import { createAddMarketplaceDialog } from './add-dialog.mjs';
import { createStorageSheet } from './storage-sheet.mjs';

export { tabFromParam, tabHash, targetFromParam } from './page.mjs';

export function mountMarketplace({ doc, win, deps }) {
  const host = doc.getElementById('mk-root') ?? doc.createElement('div');
  const page = createMarketplacePage({ doc, win, host, deps });
  page.registerTab('browse', browseTab({ doc }));
  createInstalledTab({ doc, win, page, deps });
  const marketplaces = createMarketplacesTab({ doc, win, deps, page });
  page.registerTab('marketplaces', marketplaces.spec);
  page.provide('browse', browseAction(page));
  page.provide('openPlugin', createInstallSheet({ doc, win, page, deps }).open);
  const manage = createManageSheet({ doc, win, page, deps });
  page.provide('openManage', (name, opts) => manage.open(name, opts));
  page.provide('checkHealth', (name) => manage.open(name, { section: 'health' }));
  const review = createUpdateReview({ doc, win, page, deps });
  page.provide('openUpdateReview', (names, opts) => review.open(names, opts));
  const addDialog = createAddMarketplaceDialog({ doc, win, deps, page, focusMarketplace: (id) => marketplaces.focus(id) });
  page.provide('openAddMarketplace', (o) => { addDialog.open(o); });
  const storage = createStorageSheet({ doc, win, page, deps });
  page.provide('openStorage', (o) => { storage.open(o); });
  page.provide('marketplaceAddChanged', (job) => addDialog.onJob(job));
  return page;
}
