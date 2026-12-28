import { afterEach, beforeEach, expect, it, vi } from "vitest";

const register = vi.hoisted(() => vi.fn());
vi.mock("@rightplace/ui", () => ({ registerRemoteMediaAcquire: register }));

import { routeRemoteMediaThroughCore } from "./remote-media";

type Ctx = Parameters<typeof routeRemoteMediaThroughCore>[0];
const ctxWith = (remoteMedia?: unknown) => ({ sdk: { remoteMedia } }) as unknown as Ctx;

beforeEach(() => register.mockClear());
afterEach(() => vi.unstubAllGlobals());

it("registers Core's cache once per ctx", async () => {
  const acquire = vi.fn(async () => ({ status: "ok", localUrl: "rpresource://media/a", mime: "image/png" }));
  const ctx = ctxWith({ acquire });
  routeRemoteMediaThroughCore(ctx);
  routeRemoteMediaThroughCore(ctx);
  expect(register).toHaveBeenCalledTimes(1);
  await register.mock.calls[0][0]("R1", "https://photos.test/a.jpg");
  expect(acquire).toHaveBeenCalledWith("R1", "https://photos.test/a.jpg");
});

it("leaves the route alone without the SDK part, and in a paired browser tab", () => {
  routeRemoteMediaThroughCore(ctxWith());
  vi.stubGlobal("__rp", { appletBrowserMode: true });
  routeRemoteMediaThroughCore(ctxWith({ acquire: vi.fn() }));
  expect(register).not.toHaveBeenCalled();
});
