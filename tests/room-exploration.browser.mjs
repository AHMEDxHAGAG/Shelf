import assert from "node:assert/strict";
import test from "node:test";
import { browserResult, renderBrowsers, startVite } from "./browser-utils.mjs";

test("third-person exploration, camera collision, 1st/3rd switching, seating, and High Graphics work on desktop and mobile", { timeout: 180_000 }, async () => {
  const server = await startVite();
  try {
    const [desktopDom, mobileDom] = await renderBrowsers([
      {
        url: `${server.url}/tests/fixtures/room-exploration.html?mode=verify&books=40&members=4`,
        width: 960,
        height: 540,
        maxPolls: 400,
      },
      {
        url: `${server.url}/tests/fixtures/room-exploration.html?mode=verify&books=40&members=4`,
        width: 390,
        height: 844,
        maxPolls: 400,
      },
    ]);

    for (const [label, dom] of [["desktop", desktopDom], ["mobile", mobileDom]]) {
      const r = browserResult(dom);
      assert.deepEqual(r.errors, [], `${label} errors`);
      assert.equal(r.thirdPersonOpen.perspective, "third-person", `${label} starts in third-person`);
      assert.equal(r.thirdPersonOpen.avatarVisible, true, `${label} local avatar visible in 3rd person`);
      assert.equal(r.thirdPersonOpen.headVisible, true, `${label} local head visible in 3rd person`);
      assert.equal(r.thirdPersonOpen.carriedHudVisible, false, `${label} FP hands hidden in 3rd person`);

      assert.equal(r.orbitDrag.yawChanged, true, `${label} orbit drag updates yaw`);
      assert.equal(r.orbitDrag.avatarStayedStill, true, `${label} orbit drag does not spin idle avatar`);

      for (const check of ["wheelZoom", "swipe", "pinch", "firstSwipe", "readingIgnoresWheel", "stoppedOnFailure"]) {
        assert.equal(r[check], true, label + " " + check);
      }

      assert.equal(r.wallCollision.colliding, true, `${label} wall triggers collision push-in`);
      assert.equal(r.wallCollision.stayedInsideRoom, true, `${label} camera stays inside room bounds`);
      assert.ok(r.wallCollision.cameraDistance < 1.2, `${label} camera pulled closer than wall`);

      assert.equal(r.carryingThirdPerson.avatarCarriedBookAttached, true, `${label} 3rd person avatar carries book`);
      assert.equal(r.carryingThirdPerson.firstPersonHandsVisible, false, `${label} FP hands hidden in 3rd person while carrying`);

      assert.equal(r.firstPerson.perspective, "first-person", `${label} switches to 1st person`);
      assert.equal(r.firstPerson.avatarVisible, false, `${label} local avatar hidden in 1st person`);
      assert.equal(r.firstPerson.firstPersonHandsVisible, true, `${label} FP hands shown in 1st person while carrying`);

      assert.equal(r.backToThirdPerson.perspective, "third-person", `${label} switches back to 3rd person`);
      assert.equal(r.backToThirdPerson.avatarVisible, true, `${label} local avatar visible again`);
      assert.equal(r.backToThirdPerson.firstPersonHandsVisible, false, `${label} FP hands hidden again`);

      assert.equal(r.seatedReading.activeView, "reading", `${label} seated reading enters reading camera`);
      assert.equal(r.seatedReading.headHiddenAtDesk, true, `${label} seated reading hides own head`);
      assert.equal(r.stoodUp.activeView, "walking", `${label} standing up returns to walking`);
      assert.equal(r.stoodUp.perspective, "third-person", `${label} standing up preserves 3rd person`);
      assert.equal(r.stoodUp.avatarVisibleAgain, true, `${label} avatar visible after standing up`);

      assert.equal(r.graphicsToggle.standard.highGraphics, false, `${label} standard tier`);
      assert.equal(r.graphicsToggle.standard.shadowMapSize, 1024, `${label} standard shadow size`);
      assert.equal(r.graphicsToggle.standard.activePointLights, 1, `${label} standard point light budget`);
      assert.equal(r.graphicsToggle.high.highGraphics, true, `${label} high tier`);
      assert.equal(r.graphicsToggle.high.shadowMapSize, 2048, `${label} high shadow size`);
      assert.equal(r.graphicsToggle.high.activePointLights, 4, `${label} high point light budget`);
    }
  } finally {
    await server.stop();
  }
});
