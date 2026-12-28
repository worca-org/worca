export const CHAT_BUSY = Object.freeze({
  replying: "Can't archive while this chat is replying. Wait for the reply or stop it.",
  command: "Can't archive while this chat is running a command. Wait for it to finish or stop it.",
  following: "Can't archive while this chat is following a run that is still going. Wait for the run to finish.",
});

export function chatBusyReason({ inFlight = false, commands = 0, tracking = 0 } = {}) {
  if (inFlight) return 'replying';
  if (Number(commands) > 0) return 'command';
  if (Number(tracking) > 0) return 'following';
  return null;
}

export function chatGroupBusyText(title) {
  return `Can't archive while “${title || 'New chat'}” is busy. Wait for it to finish or stop it.`;
}
