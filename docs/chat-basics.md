# Chat basics

The small things in the composer and the chats list that save you a step: sending while a reply runs, reusing a
message, the context ring, what each chat is doing, the copy buttons, finding the run behind a pull request, and moving
through a long chat.

**Where to find it:** the **Chats** tab in the sidebar, and the Ask worca dock beside any page.

## Queue messages while a reply runs

You don't have to wait for Chat to finish. While a reply streams, **Add to queue** (the Send button's name) holds your
next message. Up to 3 messages wait, per chat, and each one sends when the reply before it finishes. If the reply
finishes while you are in another chat, the queue waits for **Resume queue** instead of sending unseen.

- Queued messages appear above the composer, newest on top, with the note "Sends when the reply finishes". Files
  and a quote travel with the message.
- Click a queued message, or its pencil, to edit it in place. The **×** removes it ("Remove queued message 1", with the message's number).
- At 3 the button reads **Queue full** until one sends.
- **Stop**, or a reply that fails, pauses the queue ("Queue paused"). Click **Resume queue** to send the
  next message.

## Press ↑ to reuse a message

Press **↑** in an empty composer to bring back the last message you sent in this chat. Press it again to go further
back, and **↓** to come forward. **Esc** puts your draft back. Edit the text and send it as a new message.

↑ walks the history only from an empty box or when the cursor is at the very start of the text. In the middle of a
long draft it moves the cursor as usual.

## The context ring

The ring at the right of the composer shows how full this chat's context window is. It turns amber as automatic
compaction nears, and red when compaction is soon. Hover it for the figure, such as `120.4k / 1M ctx · 12%`.

Click the ring for the details: **Context window** with the used, **Autocompact buffer** and **Free space**
rows, and how much is left "until auto-compact". Once the context is large, the popover notes that each message
re-sends about that many tokens. On the Chat page, for a chat that has
started, the click opens the Overview in the tool panel with the same Context section.

## What each chat is doing

In the chats list, a second line under a chat's title says what the chat does now: "Run needs you", "Replying",
"Running a command" or "Following a run". A chat that does nothing right now shows its title alone. The chat with a new
reply carries a small dot at the right end of its row. See the
[chats in the sidebar](chat-home.md#chats-in-the-sidebar).

## Copy buttons

A copy button sits where text is meant to be taken:

- **Copy code**, in the corner of every code block in an answer.
- **Copy command** and **Copy output** on a command card.
- **Copy message** on your own messages and on the line on top. These are icons without a word, so the tick shows there
  without the word "Copied".

Click one and the icon turns into a tick with "Copied" for a moment. It copies the plain text, never the
highlighting.

## Find the run behind a pull request

Paste a pull request link into the chat and ask which run opened it, for example "Which run made
this PR?" followed by the link. A GitHub, Azure DevOps or Bitbucket link works, and so does `owner/repo#N` or just the
number. Chat looks in the recorded runs and answers with the run.

A fix run that Watch PR started on that pull request is marked as a fix run. It never stands in for the run that
opened the pull request. If you ask from a chat in **No project**, a link to one of your projects also switches the
chat to it ([Scope from a pasted link](chat-home.md#scope-from-a-pasted-link)).

## Move through a long chat

On the Chat page, a stack of short ticks sits at the left edge of the conversation, one for each message you sent.
Each tick is a moment, and the longer, darker one is the message you are reading. Point at a tick, or reach it with
the keyboard, and a card shows your message, the first three lines of the reply and, when that turn has a card that
asks for something or stands for work, one line with its state. An amber tick has something waiting for you; a red
tick has a failure. Click a tick to bring its message to the top of the view, or press **[** and **]** outside a text
field to step to the previous or the next moment. The ticks do not show in a chat with fewer than two messages from
you, in a window 760px wide or less, or where there is no room left of the text; the Ask worca dock, a design's chat
and the Workflows chat never have them. The arrow, the line on top and more are in
[Finding your place in a long chat](chat.md#finding-your-place-in-a-long-chat).

## Related

- [Chat](chat.md): which engine answers, scopes and cards you confirm.
- [Chat home](chat-home.md): the chats in the sidebar and the page around the composer.
- [Runs](runs.md): the runs Chat finds and follows.
