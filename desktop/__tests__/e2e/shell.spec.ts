// The header and the project rail of the built app, or of the packaged one. Each app starts its own worker
// in a temp home on a free port. Expected colours are read from docs/ui-design/tokens.css.
import { expect, type Locator, type Page, test } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { type OpenApp, openApp, packaged } from './support/launch.js';
import { desktopDir, removeDir, repoRoot, tempDir } from './support/world.js';

const kind = packaged ? 'packaged' : 'built';
const picture = (page: Page, name: string) => page.screenshot({
  path: path.join(desktopDir, 'dist', 'screenshots', `shell-${name}-${process.platform}-${kind}.png`),
});

async function shellOf(opened: OpenApp): Promise<{ page: Page; header: Locator; rail: Locator }> {
  const page = await opened.app.firstWindow();
  const header = page.locator('header');
  const rail = page.getByRole('navigation', { name: 'Projects' });
  await expect(header, 'the header').toBeVisible();
  await expect(rail, 'the project rail').toBeVisible();
  return { page, header, rail };
}

test('the app opens and shows the shell (AC1)', async () => {
  const opened = await openApp();
  try {
    const { page, header, rail } = await shellOf(opened);
    await expect(header.getByRole('button', { name: 'Harness home' })).toBeVisible();
    await expect(rail.getByRole('button', { name: /^Settings/ })).toBeVisible();
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    const which = await opened.app.evaluate(({ app }) => ({ isPackaged: app.isPackaged, exe: process.execPath }));
    expect(which.isPackaged).toBe(packaged);
    if (packaged) expect(which.exe.replaceAll('\\', '/')).toContain('/desktop/dist/package/');
    await picture(page, 'opened');
  } finally {
    await opened.close();
  }
});

type Tokens = Record<string, string>;

// The custom properties of one rule of tokens.css, by its whole selector.
function block(css: string, selector: string): Tokens {
  const rule = new RegExp(`^${selector.replaceAll('.', '\\.')} \\{([^}]*)\\}`, 'm').exec(css);
  expect(rule, `the rule ${selector} of tokens.css`).not.toBeNull();
  const body = rule![1]!.replace(/\/\*[\s\S]*?\*\//g, '');
  return Object.fromEntries([...body.matchAll(/(--[A-Za-z0-9-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
}

// A hex of tokens.css as a computed style writes it.
function rgb(hex: string): string {
  const parts = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  expect(parts, `${hex} is a six digit colour`).not.toBeNull();
  return `rgb(${parts!.slice(1).map((p) => Number.parseInt(p, 16)).join(', ')})`;
}

// Every token of the look, as the themed element has it. The build writes #ffffff as #fff and rgba() as a
// hex, so both sides are compared as the window reads them.
async function expectEveryToken(root: Locator, look: string, tokens: Tokens): Promise<void> {
  expect(Object.keys(tokens).length, 'companion: the tokens were read').toBeGreaterThan(30);
  const { shown, wanted } = await root.evaluate((element, expected) => {
    const probe = element.appendChild(document.createElement('i'));
    const asRead = (value: string) => {
      probe.style.cssText = '';
      probe.style.color = value;
      if (probe.style.color !== '') return getComputedStyle(probe).color;
      probe.style.boxShadow = value;
      return probe.style.boxShadow === '' ? `not readable: ${value}` : getComputedStyle(probe).boxShadow;
    };
    const result = {
      shown: expected.map(([name]) => [name, asRead(getComputedStyle(element).getPropertyValue(name).trim())]),
      wanted: expected.map(([name, value]) => [name, asRead(value)]),
    };
    probe.remove();
    return result;
  }, Object.entries(tokens));
  expect(wanted.filter(([, value]) => value!.startsWith('not readable')), 'companion: every token was read').toEqual([]);
  expect(Object.fromEntries(shown), `${look}: every token`).toEqual(Object.fromEntries(wanted));
}

test('computed colours equal tokens.css in all four looks (AC3)', async () => {
  const css = fs.readFileSync(path.join(repoRoot, 'docs', 'ui-design', 'tokens.css'), 'utf8').replace(/\r\n/g, '\n');
  const dark = block(css, '.t-dark');
  const light = block(css, '.t-light');
  const looks: [string, Tokens][] = [
    ['dark', dark], ['dark-soft', { ...dark, ...block(css, '.t-dark.tone-soft') }],
    ['light-soft', { ...light, ...block(css, '.t-light.tone-soft') }], ['light', light],
  ];
  const opened = await openApp();
  try {
    const { page, header, rail } = await shellOf(opened);
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    const mac = process.platform === 'darwin';
    await expect(header.getByRole('button', { name: /Jump to, answer, or run/ })).toContainText(mac ? '⌘K' : 'Ctrl K');
    await expect(rail).toContainText(mac ? 'Projects on this Mac' : 'Projects on this PC');

    const root = page.locator('.t-dark, .t-light');
    await expect(root, 'one element carries the theme').toHaveCount(1);
    const group = header.getByRole('group', { name: 'Home screen' });
    const theme = header.getByRole('button', { name: /^Switch to (light|dark) mode$/ });
    // What the window paints, and the token the design gives it.
    const painted: [string, Locator, string, string][] = [
      ['header background', header, 'background-color', '--bg'],
      ['header line', header, 'border-bottom-color', '--line'],
      ['rail background', rail, 'background-color', '--rail'],
      ['rail line', rail, 'border-right-color', '--line'],
      ['rail title', rail.getByText(/^Projects on this/), 'color', '--dim'],
      ['Board and Focus well', group, 'background-color', '--sunk'],
      ['theme button', theme, 'background-color', '--surface'],
      ['theme button icon', theme, 'color', '--text'],
    ];

    for (const [look, tokens] of looks) {
      const isLight = look.startsWith('light');
      if ((await root.getAttribute('class'))!.includes('t-light') !== isLight) await theme.click();
      await expect(root).toHaveClass(new RegExp(isLight ? '\\bt-light\\b' : '\\bt-dark\\b'));
      // No screen of this story sets the tone, so the class is set here.
      await root.evaluate((element, soft) => element.classList.toggle('tone-soft', soft), look.endsWith('soft'));
      await page.mouse.move(0, 0);

      const table: string[] = [];
      for (const [what, locator, property, token] of painted) {
        const read = () => locator.evaluate((e, p) => getComputedStyle(e).getPropertyValue(p), property);
        const wanted = rgb(tokens[token]!);
        await expect.poll(read, { message: `${look}: ${what} is ${token}` }).toBe(wanted);
        table.push(`${what} ${token} ${tokens[token]} = ${wanted}`);
      }
      await expectEveryToken(root, look, tokens);
      console.log(`${look}: ${Object.keys(tokens).length} tokens equal\n  ${table.join('\n  ')}`);
      await picture(page, look);
    }
  } finally {
    await opened.close();
  }
});

test('Inter and JetBrains Mono load from the app (AC6)', async () => {
  const opened = await openApp();
  try {
    const { page, header } = await shellOf(opened);
    const files: string[] = [];
    page.on('response', (response) => {
      if (/\.woff2?$/.test(response.url()) && response.ok()) files.push(response.url());
    });
    // Loaded again once it is connected, so that every font file is seen as it arrives.
    await expect(page.getByText('Connected', { exact: true })).toBeVisible();
    await page.reload();
    await expect(header).toBeVisible();

    const wanted: [string, string][] = [
      ['Inter', '400'], ['Inter', '500'], ['Inter', '600'], ['JetBrains Mono', '400'], ['JetBrains Mono', '500'],
    ];
    for (const [family, weight] of wanted) {
      // Asking for a weight that is missing gives the nearest one, so the weights are compared.
      const faces = await page.evaluate(async ([f, w]) => (await document.fonts.load(`${w} 14px "${f}"`, 'Harness'))
        .map((face) => ({ weight: face.weight, status: face.status })), [family, weight] as const);
      expect(faces.length, `${family} ${weight} comes with the app`).toBeGreaterThan(0);
      expect(faces, `${family} ${weight}`).toEqual(faces.map(() => ({ weight, status: 'loaded' })));
    }
    // The files themselves: a font of the same name installed on this computer is not one of these.
    for (const [family, weight] of wanted) {
      const name = `${family.toLowerCase().replace(' ', '-')}-latin-${weight}-normal`;
      await expect.poll(() => files.filter((url) => url.includes(name)), { message: `the file of ${family} ${weight}` })
        .not.toEqual([]);
    }
    expect(files.filter((url) => !url.startsWith('app://harness/')), 'from the app itself').toEqual([]);
    console.log('font files loaded:', files.join(' '));

    const familyOf = (locator: Locator) => locator.evaluate((e) => getComputedStyle(e).fontFamily);
    expect(await familyOf(header.getByRole('button', { name: 'Board' }))).toMatch(/^"?Inter\b/);
    expect(await familyOf(header.locator('kbd'))).toMatch(/^"?JetBrains Mono\b/);
  } finally {
    await opened.close();
  }
});

test('the theme choice survives a restart of the app (AC6)', async () => {
  const userData = tempDir('harness-userdata-');
  try {
    const first = await openApp({ userData });
    try {
      const { page, header } = await shellOf(first);
      await header.getByRole('button', { name: 'Switch to light mode' }).click();
      await expect(page.locator('.t-light')).toHaveCount(1);
    } finally {
      await first.close();
    }
    const second = await openApp({ userData });
    try {
      const { page, header } = await shellOf(second);
      await expect(header.getByRole('button', { name: 'Switch to dark mode' })).toBeVisible();
      await expect(page.locator('.t-light'), 'light again').toHaveCount(1);
      await expect(page.locator('.t-dark')).toHaveCount(0);
    } finally {
      await second.close();
    }
  } finally {
    removeDir(userData);
  }
});

test('the rail stacks on a narrow window (AC7)', async () => {
  const opened = await openApp();
  try {
    const { page, rail } = await shellOf(opened);
    const main = page.locator('main');
    await expect(main).toBeVisible();
    const boxes = async () => ({ rail: (await rail.boundingBox())!, main: (await main.boundingBox())! });
    // Gives the width the window took: a display narrower than the one asked for may hold it back.
    const setWidth = (width: number) => opened.app.evaluate(({ BrowserWindow }, w) => {
      const window = BrowserWindow.getAllWindows()[0]!;
      window.setContentSize(w, 700);
      return window.getContentSize()[0]!;
    }, width);
    const shows = (width: number) => expect.poll(() => page.evaluate(() => window.innerWidth)).toBe(width);
    const resize = async (width: number) => {
      await setWidth(width);
      await shows(width);
    };

    // The design's wide screenshot, where the display has room for it.
    const widest = await setWidth(1440);
    if (widest === 1440) {
      await shows(1440);
      await picture(page, 'wide-1440');
    } else console.log(`no 1440 screenshot: this display gives a window ${widest} wide`);

    // Not more: a CI runner's desktop is about 1024 wide. Still wider than the 892 where the rail stacks.
    await resize(1000);
    const wide = await boxes();
    expect(wide.main.x, 'wide: the content is beside the rail').toBeGreaterThanOrEqual(wide.rail.x + wide.rail.width - 1);
    expect(wide.rail.width).toBeLessThanOrEqual(260);
    await picture(page, 'wide');

    await resize(700);
    const narrow = await boxes();
    expect(narrow.main.y, 'narrow: the rail is above the content').toBeGreaterThanOrEqual(narrow.rail.y + narrow.rail.height - 1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth), 'nothing sticks out').toBeLessThanOrEqual(700);
    await picture(page, 'narrow');
  } finally {
    await opened.close();
  }
});
