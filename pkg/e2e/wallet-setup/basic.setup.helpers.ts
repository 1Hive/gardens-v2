import type { Page } from "@playwright/test";
import { MetaMask } from "@synthetixio/synpress/playwright";
import { getConfig } from "../tests/utils/config";

const { walletSeedPhrase: SEED_PHRASE, rpcUrl, chainId } = getConfig();
const RETRIES = 3;

const OP_MAINNET = {
  name: "OP Mainnet",
  rpcUrl: rpcUrl?.trim() || "https://mainnet.optimism.io",
  chainId: 10,
  symbol: "ETH",
  blockExplorerUrl: "https://optimistic.etherscan.io"
};

const SEPOLIA = {
  name: "Sepolia",
  rpcUrl: rpcUrl?.trim() || "https://rpc.sepolia.org",
  chainId: 11155111,
  symbol: "ETH",
  blockExplorerUrl: "https://sepolia.etherscan.io"
};

const chain = chainId.toString() === "11155111" ? SEPOLIA : OP_MAINNET;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function clickFirstVisible(
  walletPage: any,
  selectors: string[],
  timeout = 1500
) {
  for (const selector of selectors) {
    const locator = walletPage.locator(selector).first();
    const isVisible = await locator.isVisible().catch(() => false);
    if (!isVisible) {
      continue;
    }
    await locator.click({ timeout }).catch(() => {});
    return true;
  }
  return false;
}

async function waitAndClickFirstVisible(
  walletPage: any,
  selectors: string[],
  waitMs: number,
  clickTimeout = 2000
) {
  const startTime = Date.now();
  while (Date.now() - startTime < waitMs) {
    const clicked = await clickFirstVisible(
      walletPage,
      selectors,
      clickTimeout
    );
    if (clicked) {
      return true;
    }
    await sleep(250);
  }

  return false;
}

async function fillFirstVisibleInput(
  walletPage: any,
  selectors: string[],
  value: string
) {
  for (const selector of selectors) {
    const locator = walletPage.locator(selector).first();
    const isVisible = await locator.isVisible().catch(() => false);
    if (!isVisible) {
      continue;
    }
    await locator.fill(value, { timeout: 2000 }).catch(() => {});
    return true;
  }
  return false;
}

async function dismissTransientPopovers(walletPage: any) {
  const closeSelectors = [
    '[data-testid="popover-close"]',
    'button[aria-label="Close"]'
  ];

  for (let i = 0; i < 6; i++) {
    let clicked = false;

    for (const selector of closeSelectors) {
      const button = walletPage.locator(selector).first();
      if (await button.isVisible().catch(() => false)) {
        await button.click({ timeout: 1000 }).catch(() => {});
        clicked = true;
      }
    }

    await walletPage.keyboard.press("Escape").catch(() => {});
    await sleep(250);

    if (!clicked) {
      return;
    }
  }
}

async function importWallet(
  walletPage: Page,
  seedPhrase: string,
  password: string
) {
  let stage = "opening recovery-phrase import";
  try {
    await walletPage.getByTestId("onboarding-import-wallet").click();
    await walletPage.getByTestId("onboarding-import-with-srp-button").click();

    stage = "entering the recovery phrase";
    const normalizedPhrase = seedPhrase.trim().split(/\s+/).join(" ");
    await walletPage.getByTestId("srp-input-import__srp-note").focus();
    await walletPage.keyboard.type(normalizedPhrase, { delay: 10 });
    stage = "confirming the recovery phrase";
    await walletPage.getByTestId("import-srp-confirm").click();

    stage = "setting the wallet password";
    await walletPage.getByTestId("create-password-new-input").fill(password);
    await walletPage.getByTestId("create-password-confirm-input").fill(password);
    await walletPage.getByTestId("create-password-terms").click();
    await walletPage.getByTestId("create-password-submit").click();

    stage = "completing onboarding preferences";
    await walletPage.locator("#metametrics-opt-in").click();
    await walletPage.getByTestId("metametrics-i-agree").click();
  } catch {
    throw new Error(`MetaMask onboarding failed while ${stage}`);
  }
}

async function openWalletFromReadyScreen(walletPage: any) {
  const clicked = await clickFirstVisible(
    walletPage,
    [
      '[data-testid="onboarding-complete-done"]',
      'button:has-text("Open wallet")',
      'button:has-text("Open Wallet")'
    ],
    3000
  );

  if (!clicked) {
    return;
  }

  await walletPage.goto(new URL("/home.html", walletPage.url()).href, {
    waitUntil: "domcontentloaded"
  });
}

async function withRetry(taskName: string, task: () => Promise<void>) {
  let lastError: unknown;

  for (let attempt = 1; attempt <= RETRIES; attempt++) {
    try {
      await task();
      return;
    } catch (error) {
      lastError = error;
      if (attempt === RETRIES) {
        throw error;
      }
      console.warn(
        `[wallet-setup] ${taskName} failed on attempt ${attempt}/${RETRIES}, retrying...`
      );
      await sleep(1500);
    }
  }

  throw lastError;
}

async function fallbackAddAndSwitchNetwork(walletPage: any, metamask: any) {
  const currentUrl = walletPage.url();
  if (!currentUrl.startsWith("chrome-extension://")) {
    throw new Error(`Wallet page is not an extension page: ${currentUrl}`);
  }

  const walletHome = new URL("/home.html", currentUrl);
  const addNetwork = new URL("#settings/networks/add-network", walletHome);
  await walletPage.goto(addNetwork.href);
  await walletPage.waitForLoadState("domcontentloaded");
  await dismissTransientPopovers(walletPage);

  const networkNameFilled = await fillFirstVisibleInput(
    walletPage,
    [
      ".networks-tab__add-network-form .form-field:nth-child(1) input",
      'input[name="networkName"]',
      '[data-testid="network-form-network-name"] input'
    ],
    chain.name
  );
  const rpcFilled = await fillFirstVisibleInput(
    walletPage,
    [
      ".networks-tab__add-network-form .form-field:nth-child(2) input",
      'input[name="rpcUrl"]',
      '[data-testid="network-form-rpc-url"] input'
    ],
    chain.rpcUrl
  );
  const chainIdFilled = await fillFirstVisibleInput(
    walletPage,
    [
      ".networks-tab__add-network-form .form-field:nth-child(3) input",
      'input[name="chainId"]',
      '[data-testid="network-form-chain-id"] input'
    ],
    String(chain.chainId)
  );
  const symbolFilled = await fillFirstVisibleInput(
    walletPage,
    [
      ".networks-tab__add-network-form .form-field:nth-child(4) input",
      'input[name="ticker"]',
      '[data-testid="network-form-symbol"] input'
    ],
    chain.symbol
  );

  if (!networkNameFilled || !rpcFilled || !chainIdFilled || !symbolFilled) {
    throw new Error(
      "Could not locate one or more network form inputs in MetaMask"
    );
  }

  await fillFirstVisibleInput(
    walletPage,
    [
      ".networks-tab__add-network-form .form-field:last-child input",
      'input[name="blockExplorerUrl"]',
      '[data-testid="network-form-block-explorer-url"] input'
    ],
    chain.blockExplorerUrl
  );

  const saveClicked = await clickFirstVisible(walletPage, [
    ".networks-tab__add-network-form-footer button.btn-primary",
    '[data-testid="network-form-save"]',
    'button[type="submit"]'
  ]);

  if (!saveClicked) {
    throw new Error("Could not find network save button in MetaMask");
  }

  await sleep(1000);
  await dismissTransientPopovers(walletPage);
  await walletPage.goto(walletHome.href);
  await walletPage.waitForLoadState("domcontentloaded");
  await dismissTransientPopovers(walletPage);
  await clickFirstVisible(
    walletPage,
    [".home__new-network-added__switch-to-button"],
    1000
  );

  await metamask.switchNetwork(chain.name);
}

export async function runBasicWalletSetup(
  context: any,
  walletPage: any,
  password: string
) {
  if (!SEED_PHRASE) {
    throw new Error("E2E_WALLET_SEED_PHRASE environment variable is not set");
  }

  walletPage.setDefaultTimeout(45000);
  await importWallet(walletPage, SEED_PHRASE, password);

  walletPage.setDefaultTimeout(8000);
  const metamask = new MetaMask(context, walletPage, password);

  // Newer MetaMask onboarding can stop on "Your wallet is ready!" and block
  // network actions until the user confirms by opening the wallet home.
  await withRetry("openWalletFromReadyScreen", async () => {
    await openWalletFromReadyScreen(walletPage);
  });

  await dismissTransientPopovers(walletPage);

  try {
    await withRetry(`switchNetwork(${chain.name})`, async () => {
      await dismissTransientPopovers(walletPage);
      try {
        await metamask.switchNetwork(chain.name);
        return;
      } catch {}

      await dismissTransientPopovers(walletPage);
      try {
        await metamask.addNetwork(chain);
      } catch {
        await fallbackAddAndSwitchNetwork(walletPage, metamask);
        return;
      }
      await dismissTransientPopovers(walletPage);
      await metamask.switchNetwork(chain.name);
    });
  } catch (error) {
    console.warn(
      `[wallet-setup] Unable to pre-switch to ${chain.name}; continuing without preconfiguration.`,
      error
    );
  }
}
