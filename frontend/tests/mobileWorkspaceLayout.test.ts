import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  COMPACT_DOCK_BREAKPOINT_PX,
  MOBILE_BREAKPOINT_PX,
  getDockGeometry,
  isMobileViewport,
  resolveMobileActiveWindow,
} from '../src/workspace/mobileWorkspaceLayout.ts';

describe('mobileWorkspaceLayout', () => {
  it('detects mobile widths strictly below the md breakpoint', () => {
    assert.equal(isMobileViewport(0), false);
    assert.equal(isMobileViewport(375), true);
    assert.equal(isMobileViewport(MOBILE_BREAKPOINT_PX - 1), true);
    assert.equal(isMobileViewport(MOBILE_BREAKPOINT_PX), false);
    assert.equal(isMobileViewport(1280), false);
  });

  it('picks the focused open window on mobile or falls back to the first open window', () => {
    assert.equal(resolveMobileActiveWindow([], null), null);
    assert.equal(resolveMobileActiveWindow(['chat', 'blueprint', 'roster'], 'blueprint'), 'blueprint');
    assert.equal(resolveMobileActiveWindow(['chat', 'blueprint', 'roster'], 'inspector'), 'chat');
    assert.equal(resolveMobileActiveWindow(['command', 'inspector'], null), 'command');
  });

  it('shrinks the Dock and disables hover zoom on mobile screens', () => {
    const phone = getDockGeometry(375);
    assert.equal(phone.isMobile, true);
    assert.equal(phone.magnify, false);
    assert.equal(phone.baseSize, 38);
    assert.equal(phone.maxSize, 38);

    const largePhone = getDockGeometry(COMPACT_DOCK_BREAKPOINT_PX);
    assert.equal(largePhone.isMobile, true);
    assert.equal(largePhone.magnify, false);
    assert.equal(largePhone.baseSize, 40);

    const desktop = getDockGeometry(MOBILE_BREAKPOINT_PX);
    assert.equal(desktop.isMobile, false);
    assert.equal(desktop.magnify, true);
    assert.equal(desktop.baseSize, 44);
    assert.equal(desktop.maxSize, 66);
  });
});
