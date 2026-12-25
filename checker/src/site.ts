/** Entry for early-access.html: analytics and the form. */
import { startAnalytics } from './analytics.ts';
import { mountEarlyAccess } from './contact.ts';

startAnalytics();
const root = document.getElementById('early-access-form');
if (root) mountEarlyAccess(root);
