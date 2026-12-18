// A change on the Docs Appearance page reaches open editors. In the trusted tier the settings page
// and the editors share one window (a window event); in the iframe tier each is its own frame, so
// the change also goes through the same-Applet view relay (`ctx.views`, SDK API 6.1). A receiver
// may hear both; every listener only sets a value, so hearing it twice is harmless.
// The relay reaches only frames in Core's window, so the change is also sent as this Applet's own
// event, which Core forwards to the Applet's pages in the paired browser (the website view did not
// follow a change until it was reloaded, 2026-12-18).

/** The Applet event that carries an appearance change to every host: `{ topic, detail }`. */
export const APPEARANCE_EVENT = "@rightplace/docs.appearanceChanged";

type AppletEvents = {
  emit(name: string, payload?: unknown): Promise<void> | void;
  listen(name: string, cb: (payload: unknown) => void): Promise<() => void>;
};

function appletEvents(ctx: unknown): AppletEvents | null {
  const events = (ctx as { sdk?: { events?: AppletEvents } } | null)?.sdk?.events;
  return events && typeof events.emit === "function" && typeof events.listen === "function" ? events : null;
}

type ViewRelay = {
  post(topic: string, data: unknown): void;
  on(topic: string, cb: (data: unknown) => void): () => void;
};

function relay(ctx: unknown): ViewRelay | null {
  const views = (ctx as { views?: ViewRelay } | null)?.views;
  return views && typeof views.post === "function" && typeof views.on === "function" ? views : null;
}

export function announceAppearance(ctx: unknown, topic: string, detail: unknown): void {
  if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(topic, { detail }));
  try {
    relay(ctx)?.post(topic, detail);
  } catch (error) {
    console.warn("[docs] announcing an appearance change failed", error);
  }
  try {
    void Promise.resolve(appletEvents(ctx)?.emit(APPEARANCE_EVENT, { topic, detail })).catch((error) => {
      console.warn("[docs] sending an appearance change to other hosts failed", error);
    });
  } catch (error) {
    console.warn("[docs] sending an appearance change to other hosts failed", error);
  }
}

export function followAppearance(ctx: unknown, topic: string, onChange: (detail: unknown) => void): () => void {
  const onWindow = (event: Event) => onChange((event as CustomEvent<unknown>).detail);
  window.addEventListener(topic, onWindow);
  let stopRelay: (() => void) | undefined;
  try {
    stopRelay = relay(ctx)?.on(topic, onChange);
  } catch (error) {
    console.warn("[docs] following appearance changes failed", error);
  }
  let stopEvent: (() => void) | undefined;
  let stopped = false;
  try {
    void appletEvents(ctx)?.listen(APPEARANCE_EVENT, (payload) => {
      const message = payload as { topic?: unknown; detail?: unknown } | null;
      if (message?.topic === topic) onChange(message.detail);
    }).then((off) => {
      if (stopped) off();
      else stopEvent = off;
    }).catch((error) => {
      console.warn("[docs] following appearance changes from other hosts failed", error);
    });
  } catch (error) {
    console.warn("[docs] following appearance changes from other hosts failed", error);
  }
  return () => {
    stopped = true;
    window.removeEventListener(topic, onWindow);
    stopRelay?.();
    stopEvent?.();
  };
}
