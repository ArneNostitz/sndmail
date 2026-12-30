import { createMemoryHistory } from "@tanstack/react-router";
import { vi } from "vitest";

vi.mock("@/App", () => ({ default: () => null }));
vi.mock("@/components/layout/MailLayout", () => ({ MailLayout: () => null }));

import { router } from "./index";
import { navigateBack, navigateToPeople, navigateToThread } from "./navigate";

// Against the real router: what matters is that the label and thread in the
// path survive, and that is the router's doing
async function at(path: string) {
  router.update({ ...router.options, history: createMemoryHistory({ initialEntries: [path] }) } as never);
  await router.load();
}
const settle = () => router.load();
const here = () => ({ path: router.state.location.pathname, people: (router.state.location.search as { people?: string }).people });

it("opens over the current thread and goes back to it", async () => {
  await at("/mail/sent/thread/t1");
  navigateToPeople(["Sam@acme.com", "beta.io"]);
  await settle();
  expect(here()).toEqual({ path: "/mail/sent/thread/t1", people: "sam@acme.com,beta.io" });
  navigateBack();
  await settle();
  expect(here()).toEqual({ path: "/mail/sent/thread/t1", people: undefined });
});

it("keeps a label id with reserved characters intact", async () => {
  await at("/label/work%2F%24x");
  const before = here().path;
  navigateToPeople(["acme.com"]);
  await settle();
  expect(here()).toEqual({ path: before, people: "acme.com" });
});

it("closes when a thread is opened", async () => {
  await at("/mail/inbox?people=acme.com");
  navigateToThread("t2");
  await settle();
  expect(here()).toEqual({ path: "/mail/inbox/thread/t2", people: undefined });
});

it("opens beside the inbox from a page with no mail on it", async () => {
  await at("/tasks");
  navigateToPeople(["acme.com"]);
  await settle();
  expect(here()).toEqual({ path: "/mail/inbox", people: "acme.com" });
});
