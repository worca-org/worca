// src/core/chat-widgets/flag.mjs — the Labs flag of chat widgets (plan 01 C11, README S1). Read fresh on every call:
// the routes, the `ask-widgets` signal and (01-3) the turn ask it each time, so turning it off takes effect at once.
import { flagEnabled } from '../flags.mjs';

/** @returns {boolean} whether chat widgets are on */
export const chatWidgetsOn = () => flagEnabled('chatWidgets');
