// A change on the Docs Appearance page reaches open editors. In the trusted tier the settings page
// and the editors share one window (a window event); in the iframe tier each is its own frame, so
// the change also goes through the same-Applet view relay (`ctx.views`, SDK API 6.1). A receiver
// may hear both; every listener only sets a value, so hearing it twice is harmless.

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
  return () => {
    window.removeEventListener(topic, onWindow);
    stopRelay?.();
  };
}
