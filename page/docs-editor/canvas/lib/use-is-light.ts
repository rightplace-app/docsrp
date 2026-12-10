// Bundle-local theme detector. Host applies a `dark` class on
// `<html>` (Tailwind dark-mode convention). We watch the class list
// via MutationObserver and return whether light mode is active.

import { useEffect, useState } from "react";

export function useIsLight(): boolean {
  const read = () => !document.documentElement.classList.contains("dark");
  const [isLight, setIsLight] = useState<boolean>(() => read());

  useEffect(() => {
    const obs = new MutationObserver(() => setIsLight(read()));
    obs.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
    return () => obs.disconnect();
  }, []);

  return isLight;
}
