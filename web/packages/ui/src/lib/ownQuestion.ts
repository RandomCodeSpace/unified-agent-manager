// A question that the owner starts on one of their messages: Rewind, Branch or Edit. It has the message field until it is
// answered or left, as a request of the agent has it (components/composer/own.tsx).
import type { Attachment } from '../api';

interface OnMessage {
  sessionId: string;
  userItemId: string;
  /** Leaves it with no change. The focus goes back to the button that opened it. */
  cancel: () => void;
  /** It is answered. `rewound`: what the conversation line marks is gone from the conversation. */
  done: (rewound?: boolean) => void;
}

export interface RewindQuestion extends OnMessage {
  kind: 'rewind';
  /** How the message starts; undefined when it has no text. */
  start?: string;
}

export interface BranchQuestion extends OnMessage {
  kind: 'branch';
  /** How the answer starts that the new thread begins after. */
  start?: string;
}

/** A past prompt of the owner that is edited, to rewind to before it and send the edit. */
export interface Editing extends OnMessage {
  kind: 'edit';
  /** The whole original prompt, read on demand. */
  text: string;
  attachments: Attachment[];
  time: string;
}

export type OwnQuestion = RewindQuestion | BranchQuestion | Editing;
