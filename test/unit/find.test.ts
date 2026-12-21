import assert from 'node:assert/strict';
import {describe, it} from 'node:test';
import {setImmediate} from 'node:timers/promises';

import {errors} from 'appium/driver.js';
import {util} from 'appium/support.js';
import {ConditionUnmetError, withTimeout} from 'asyncbox';

import {AtspiSession} from '../../lib/atspi/session.js';
import {LinuxDriver} from '../../lib/driver.js';
import {FakeTransport, createCalculatorApp, createRef} from '../helpers/fake-transport.js';

function createDriver(): LinuxDriver {
  const fake = new FakeTransport(createCalculatorApp());
  const driver = new LinuxDriver({} as any);
  driver.atspi = new AtspiSession(fake, fake);
  driver.appRef = createRef('/root');
  driver.opts = {} as any;
  return driver;
}

describe('findElOrEls', () => {
  it('finds elements with every strategy', async () => {
    const driver = createDriver();
    for (const [strategy, selector, count] of [
      ['xpath', '//button', 2],
      ['id', 'calc_7_button', 1],
      ['accessibility id', '42', 1],
      ['name', '7', 1],
      ['class name', 'button', 2],
      ['-linux predicate string', "role == 'button'", 2],
      ['-linux class chain', '**/button[`name == "7"`]', 1],
    ] as const) {
      assert.equal((await driver.findElOrEls(strategy, selector, true)).length, count, `${strategy} ${selector}`);
    }
  });

  it('reports a locator that cannot be used as an invalid selector, saying what is wrong', async () => {
    const driver = createDriver();
    const rejected = async (strategy: string, selector: string, message: RegExp) =>
      await assert.rejects(
        async () => await driver.findElOrEls(strategy, selector, true),
        (e: unknown) => {
          assert.ok(e instanceof errors.InvalidSelectorError, `${strategy} ${selector}: ${e}`);
          assert.match((e as Error).message, message);
          return true;
        },
      );
    await rejected(
      'css selector',
      'x',
      /^Invalid 'css selector' locator: the strategy is not supported; use one of: xpath, id/,
    );
    await rejected('-linux predicate string', "colour == 'x'", /Unknown property 'colour'.*\(at position 0\)/);
    await rejected(
      '-linux class chain',
      'a/b[0]',
      /^Invalid '-linux class chain' locator 'a\/b\[0\]': .*\(at position 3\)/,
    );
    await rejected('xpath', '//[', /^Invalid 'xpath' locator '\/\/\['/);
    await rejected(
      'xpath',
      'count(//*)',
      /^Invalid 'xpath' locator 'count\(\/\/\*\)': The expression must select nodes/,
    );
  });

  it('does not wait for the implicit timeout before reporting an invalid locator', async () => {
    const driver = createDriver();
    driver.implicitWaitMs = 5000;
    const rejected = Promise.all([
      assert.rejects(async () => await driver.findElOrEls('-linux predicate string', 'x ~ y', false)),
      assert.rejects(async () => await driver.findElOrEls('xpath', '//[', false)),
    ]);
    await withTimeout(rejected, 1000);
  });

  it('counts the first tree traversal toward the implicit wait', async (t) => {
    const driver = createDriver();
    driver.implicitWaitMs = 100;
    t.mock.timers.enable({apis: ['Date']});
    t.mock.method(performance, 'now', () => Date.now());
    const search = t.mock.fn(async () => {
      t.mock.timers.tick(200);
      return [];
    });
    driver.requireApp().atspi.prepareLookup = () => search;

    assert.deepEqual(await driver.findElOrEls('id', 'missing', true), []);
    assert.equal(search.mock.callCount(), 1);
  });

  for (const {waitMs, appearsAt, ticks, mult} of [
    {waitMs: 250, appearsAt: 100, ticks: [250], mult: false},
    {waitMs: 500, appearsAt: 400, ticks: [300, 200], mult: true},
  ]) {
    it(`finds an element that appears during the last sleep of a ${waitMs} ms wait`, async (t) => {
      const driver = createDriver();
      driver.implicitWaitMs = waitMs;
      t.mock.timers.enable({apis: ['Date', 'setTimeout']});
      t.mock.method(performance, 'now', () => Date.now());
      const late = createRef('/late');
      const search = t.mock.fn(async () => (Date.now() >= appearsAt ? [late] : []));
      driver.requireApp().atspi.prepareLookup = () => search;

      const result = driver.findElOrEls('id', 'late', mult);
      for (const tick of ticks) {
        await setImmediate();
        t.mock.timers.tick(tick);
      }

      const found = await result;
      const expected = util.wrapElement(driver.elements.register(late));
      assert.deepEqual(found, mult ? [expected] : expected);
      assert.equal(search.mock.callCount(), ticks.length + 1);
    });
  }

  it('propagates a timeout raised by the lookup itself', async () => {
    const driver = createDriver();
    const failure = new ConditionUnmetError('D-Bus lookup timed out');
    driver.requireApp().atspi.prepareLookup = () => async () => {
      throw failure;
    };

    await assert.rejects(driver.findElOrEls('id', 'missing', true), (e) => e === failure);
  });

  it('reports a missing element as such, not as an invalid selector', async () => {
    const driver = createDriver();
    await assert.rejects(
      async () => await driver.findElOrEls('-linux predicate string', "name == 'nope'", false),
      errors.NoSuchElementError,
    );
  });
});
