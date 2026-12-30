/**
 * VisualHandGH — The types of live conversation
 *
 * Eight modes share three screens, one connection, and one camera and avatar frame per screen.
 * - screen:      which of the three screens the mode uses
 * - labels:      words on that screen that differ in this mode ({ selector: text })
 * - demoActions: the example buttons in Demo Mode
 * - cameraLater: the camera stays off until the user asks for it
 * - noMic:       the partner is heard on their own phone
 * - idleMinutes: how long nobody may sign or speak before the conversation ends (2 if not given)
 * Parts of the page marked data-only-mode="lecture phone-call" show only in those modes.
 */

export const SCREENS = {
  "side-by-side": { pane: "livePaneOneOnOne", avatarVideo: "liveAvatarVideo" },
  "meeting-bridge": { pane: "livePaneMeetingBridge", avatarVideo: "mbAvatarVideo" },
  "sign-to-ai": { pane: "livePaneSignToAi", avatarVideo: "aiAvatarVideo" },
};

const START_HINT = "Choose Start conversation to turn on your camera.";

export const LIVE_MODES = {
  "side-by-side": {
    screen: "side-by-side",
    record: "Side-by-Side",
    hint: "Sign naturally. Your partner can speak or type.",
    demoActions: ["simulate-asl", "simulate-speech"],
  },
  "meeting-bridge": {
    screen: "meeting-bridge",
    record: "Meeting",
    hint: "Connect the meeting sound to see captions and signing.",
    demoActions: ["simulate-meeting-speaker", "simulate-meeting-question"],
  },
  "sign-to-ai": {
    screen: "sign-to-ai",
    record: "AI assistant",
    hint: "Sign your question. You can edit it before you send it.",
    demoActions: ["simulate-ai-sign"],
  },

  // The ones under More
  "two-screens": {
    screen: "side-by-side",
    name: "Two screens",
    record: "Two screens",
    noMic: true,
    idleMinutes: 5, // the partner may need time to scan the code
    startHint: "Choose Start conversation to get a code for your partner’s phone.",
    hint: "Sign, type or tap a phrase. Your partner reads and hears it on their phone.",
    demoActions: ["simulate-asl", "simulate-speech"],
  },
  services: {
    screen: "side-by-side",
    name: "Services desk",
    record: "Services desk",
    hint: "Sign, type or tap a phrase. For a diagnosis, ask for a qualified interpreter.",
    demoActions: ["simulate-asl", "simulate-speech"],
  },
  practice: {
    screen: "sign-to-ai",
    name: "Practice",
    record: "Practice",
    hint: "Choose Start practice. Then sign your answers and send them.",
    demoActions: ["simulate-practice-answer"],
    labels: {
      "#aiAskTitle": "Your part",
      "#aiPromptLabel": "Sign or type your reply. You can edit it before sending.",
      "#aiSendLabel": "Send reply",
      "#aiAnswerTitle": "The conversation",
    },
  },
  "phone-call": {
    screen: "meeting-bridge",
    name: "Phone call",
    record: "Phone call",
    idleMinutes: 5, // being put on hold is common
    startHint: "Choose Start conversation, then make or answer the call.",
    hint: "Put the phone on speaker beside this computer, then choose Introduce me.",
    demoActions: ["simulate-caller", "simulate-call-answer"],
    labels: {
      "#mbInTitle": "The caller",
      "#mbHeardTitle": "What the caller says",
      "#mbAvatarEmpty > span": "The caller is signed here",
      "#mbCaptionsOutput": "Captions of the call appear here.",
      "#mbCaptureAudioLabel": "Listen",
      "#mbStopAudioLabel": "Stop listening",
      "#mbOutTitle": "Your answer",
      "#mbSaidTitle": "Said to the caller",
      "#mbInputLabel": "Hear the caller through",
      "#mbOutputLabel": "Play your spoken answers through",
    },
  },
  lecture: {
    screen: "meeting-bridge",
    name: "Lecture",
    record: "Lecture",
    cameraLater: true,
    idleMinutes: 10,
    startHint: "Choose Start conversation to begin listening. Your camera stays off.",
    hint: "Captions appear when someone speaks. Raise your hand to ask something.",
    demoActions: ["simulate-lecture", "simulate-meeting-question"],
    labels: {
      "#mbInTitle": "The talk",
      "#mbHeardTitle": "What the speaker says",
      "#mbAvatarEmpty > span": "The talk is signed here",
      "#mbCaptionsOutput": "Captions of the talk appear here, newest first.",
      "#mbCaptureAudioLabel": "Listen",
      "#mbStopAudioLabel": "Stop listening",
      "#mbSaidTitle": "Said to the room",
      "#mbInputLabel": "Listen through",
      "#mbOutputLabel": "Play your spoken questions through",
    },
  },
};

export const startHint = (mode) => LIVE_MODES[mode].startHint || START_HINT;
