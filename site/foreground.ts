// A real Chrome worker on a disposable queue. Deliver the pushes locally so
// this regression test needs no subscription, push provider or desktop.
import assert from "node:assert/strict";
import { startShowby } from "../packages/web/scripts/sample.ts";
import { launch } from "./cdp.ts";

const sample = await startShowby(false);
try {
  await sample.client.ask({
    lane: "art",
    question: "Keep this crop?",
    choices: [{ label: "Keep" }, { label: "Change" }],
    files: [],
  });
  const browser = await launch();
  try {
    const page = await browser.open({ width: 1366, height: 768, scale: 1 });
    const origin = sample.url;
    await page.send("Browser.grantPermissions", { origin, permissions: ["notifications"] });
    let registrationId: string | undefined;
    page.on("ServiceWorker.workerRegistrationUpdated", ({ registrations }) => {
      for (const reg of registrations)
        if (reg.scopeURL === origin + "/") registrationId = reg.registrationId;
    });
    await page.send("ServiceWorker.enable");
    const notifications: string[] = [];
    let completed = 0;
    page.on(
      "BackgroundService.backgroundServiceEventReceived",
      ({ backgroundServiceEvent: event }) => {
        if (event.service === "notifications") notifications.push(event.eventName);
        if (event.eventName === "Push event completed") completed++;
      },
    );
    for (const service of ["pushMessaging", "notifications"]) {
      await page.send("BackgroundService.startObserving", { service });
      await page.send("BackgroundService.setRecording", { service, shouldRecord: true });
    }
    await page.send("Page.addScriptToEvaluateOnNewDocument", {
      source: 'localStorage.setItem("showby.firstRun","done")',
    });
    await page.goto(origin);
    await page.until('navigator.serviceWorker.controller && document.querySelector("textarea")');
    assert.ok(registrationId);
    await page.eval('document.querySelector("textarea").focus()');
    await page.send("Input.insertText", { text: "Still writing" });
    // Pass the old two-minute idle limit without any input or mouse movement.
    const elapsed = new Promise<void>((resolve) =>
      page.on("Emulation.virtualTimeBudgetExpired", () => resolve()),
    );
    await page.send("Emulation.setVirtualTimePolicy", { policy: "advance", budget: 185000 });
    await elapsed;
    assert.ok(
      await page.eval('document.hasFocus() && document.activeElement.value==="Still writing"'),
    );
    // Other devices hear again by now; this one must still stay quiet.
    assert.equal((await sample.client.listPushDevices()).looking?.length ?? 0, 0);
    for (const quiet of [false, true]) {
      await page.send("ServiceWorker.deliverPushMessage", {
        origin,
        registrationId,
        data: JSON.stringify({
          title: "An ask is waiting",
          tag: "showby-queue",
          quiet,
          count: 1,
          waiting: 1,
        }),
      });
    }
    for (let i = 0; i < 100; i++) {
      if (completed >= 2) break;
      await Bun.sleep(30);
    }
    assert.equal(completed, 2);
    assert.deepEqual(notifications, []);

    assert.equal(await page.eval("document.activeElement.value"), "Still writing");
  } finally {
    await browser.close();
  }
} finally {
  await sample.stop();
}
