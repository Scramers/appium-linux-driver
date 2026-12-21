import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {waitForCondition} from 'asyncbox';

import {ElementGoneError} from '../atspi/index.js';
import type {ObjectRef} from '../atspi/index.js';
import type {LinuxDriver} from '../driver.js';
import {InvalidLocatorError} from '../locators/index.js';

const POLL_INTERVAL_MS = 300;
const IMPLICIT_WAIT_EXPIRED = new Error('Implicit wait expired');

declare module '../driver.js' {
  interface LinuxDriver {
    findElOrEls(...args: Parameters<typeof findElOrEls>): ReturnType<typeof findElOrEls>;
  }
}

/**
 * Every lookup reads a fresh snapshot of the tree (a few ms to ~20 ms), so there is nothing to keep in sync.
 * Retries until the implicit wait timeout, as no server-side component does it for this driver.
 *
 * @param strategy - Locator strategy
 * @param selector - Locator value
 * @param mult - Whether to return all matches
 * @param context - Id of the element to search in; the current window (or the whole app) by default
 * @throws {errors.InvalidSelectorError} If the strategy is unknown or the selector cannot be used
 * @throws {errors.NoSuchElementError} If a single element is requested and nothing matches
 * @throws {errors.StaleElementReferenceError} If the element to search in does not exist anymore
 */
export async function findElOrEls(
  this: LinuxDriver,
  strategy: string,
  selector: string,
  mult: boolean,
  context?: string,
): Promise<any> {
  const {atspi, appRef} = this.requireApp();
  const contextRef = context ? this.elements.resolve(util.unwrapElement(context)) : null;
  const deadline = performance.now() + (Number(this.implicitWaitMs) || 0);
  let matches: ObjectRef[] = [];
  try {
    const lookUp = atspi.prepareLookup(strategy, selector, {first: !mult, onWarning: (m) => this.log.debug(m)});
    let firstAttempt = true;
    await waitForCondition(
      async () => {
        // asyncbox checks again after its last sleep. Always search once, but skip overdue retries.
        if (!firstAttempt && performance.now() >= deadline) {
          throw IMPLICIT_WAIT_EXPIRED;
        }
        firstAttempt = false;
        matches = await this.withSearchWindow(async (window) => await lookUp({appRef, window, context: contextRef}));
        return matches.length > 0;
      },
      {waitMs: Math.max(0, deadline - performance.now()), intervalMs: POLL_INTERVAL_MS, error: IMPLICIT_WAIT_EXPIRED},
    );
  } catch (e) {
    // A timeout from the lookup itself must still surface.
    if (e !== IMPLICIT_WAIT_EXPIRED) {
      throw translateLookupError(e);
    }
  }
  const wrap = (ref: ObjectRef) => util.wrapElement(this.elements.register(ref));
  if (mult) {
    return matches.map(wrap);
  }
  if (matches.length === 0) {
    throw new errors.NoSuchElementError(`No element matches ${strategy} '${selector}'`);
  }
  return wrap(matches[0]);
}

/** @returns The W3C error for a failure of a lookup; other failures stay as they are */
function translateLookupError(e: unknown): unknown {
  if (e instanceof InvalidLocatorError) {
    return new errors.InvalidSelectorError(e.message);
  }
  if (e instanceof ElementGoneError) {
    return new errors.StaleElementReferenceError(e.message);
  }
  return e;
}
