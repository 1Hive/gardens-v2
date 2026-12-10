"use client";

import React, {
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AddrethConfig } from "addreth";
import { ConnectKitProvider, getDefaultConnectors, useModal } from "connectkit";
import { createPortal } from "react-dom";
import { Bounce, ToastContainer } from "react-toastify";
import { Address, Chain, isAddress } from "viem";
import { mainnet } from "viem/chains";
import { base } from "viem/chains";
import {
  ConnectorAlreadyConnectedError,
  createConfig,
  http,
  useAccount,
  useConnect,
  WagmiProvider,
} from "wagmi";
import { connect, disconnect } from "wagmi/actions";
import { mock, walletConnect } from "wagmi/connectors";
import ThemeProvider from "./ThemeProvider";
import { TransactionNotificationProvider } from "./TransactionNotificationProvider";
import { UrqlProvider } from "./UrqlProvider";
import { TribunalDisputeToasts } from "@/components/TribunalDisputeToasts";
import { CHAINS, getConfigByChain } from "@/configs/chains";
import { QUERY_PARAMS } from "@/constants/query-params";
import {
  QueryParamsProvider,
  useCollectQueryParams,
} from "@/contexts/collectQueryParams.context";
import { PubSubProvider } from "@/contexts/pubsub.context";
import { useAppSwitchNetwork } from "@/hooks/useAppSwitchNetwork";
import { useChainFromPath } from "@/hooks/useChainFromPath";
import { useNetwork } from "@/hooks/wagmiV2Compatibility";
import { useTheme } from "@/providers/ThemeProvider";
import { logOnce } from "@/utils/log";
import {
  getWalletConnectDeepLinkChoice,
  isMobileBrowser,
  WalletConnectDeepLinkChoice,
} from "@/utils/walletConnectMobile";

const dedupeChains = (chainList: Chain[]) =>
  chainList.filter(
    (candidate, index, arr) =>
      arr.findIndex((item) => item.id === candidate.id) === index,
  );

const getConfiguredChains = (preferredChain?: Chain) =>
  dedupeChains([
    ...(preferredChain ? [preferredChain] : []),
    ...CHAINS,
    base,
    mainnet,
  ]);

const APP_NAME = "Gardens V2";
const APP_DESCRIPTION = "Gardens governance and funding";
const APP_URL =
  typeof window === "undefined" ?
    "https://app.gardens.fund"
  : window.location.origin;
const APP_ICON = `${APP_URL}/favicon.ico`;
const APP_METADATA = {
  name: APP_NAME,
  icon: APP_ICON,
  description: APP_DESCRIPTION,
  url: APP_URL,
  icons: [APP_ICON],
};
const WALLET_STORAGE_MIGRATION_KEY =
  "gardens.wallet-storage-migration.connectkit.v2";
const STALE_WALLET_STORAGE_EXACT_KEYS = new Set([
  "wagmi.cache",
  "wagmi.connected",
  "wagmi.store",
  "wagmi.wallet",
  "WALLETCONNECT_DEEPLINK_CHOICE",
]);
const STALE_WALLET_STORAGE_PREFIXES = [
  "rainbowkit.",
  "rk_",
  "rk-",
  "walletconnect",
  "WALLETCONNECT_",
  "wc@2:",
];

const CONNECT_KIT_THEME = {
  "--ck-font-family": "var(--font-chakra)",
  "--ck-border-radius": "16px",
  "--ck-overlay-background": "var(--ck-gardens-overlay-background)",
  "--ck-modal-box-shadow": "var(--ck-gardens-modal-box-shadow)",
  "--ck-body-color": "var(--ck-gardens-body-color)",
  "--ck-body-color-muted": "var(--ck-gardens-body-color-muted)",
  "--ck-body-color-muted-hover": "var(--ck-gardens-body-color-muted-hover)",
  "--ck-body-background": "var(--ck-gardens-body-background)",
  "--ck-body-background-transparent":
    "var(--ck-gardens-body-background-transparent)",
  "--ck-body-background-secondary":
    "var(--ck-gardens-body-background-secondary)",
  "--ck-body-background-secondary-hover-background":
    "var(--ck-gardens-body-background-secondary-hover-background)",
  "--ck-body-background-secondary-hover-outline":
    "var(--ck-gardens-body-background-secondary-hover-outline)",
  "--ck-body-background-tertiary": "var(--ck-gardens-body-background-tertiary)",
  "--ck-body-action-color": "var(--ck-gardens-body-action-color)",
  "--ck-body-divider": "var(--ck-gardens-body-divider)",
  "--ck-body-color-danger": "#eb4848",
  "--ck-body-color-valid": "var(--ck-gardens-body-color-valid)",
  "--ck-primary-button-color": "var(--ck-gardens-primary-button-color)",
  "--ck-primary-button-background":
    "var(--ck-gardens-primary-button-background)",
  "--ck-primary-button-hover-background":
    "var(--ck-gardens-primary-button-hover-background)",
  "--ck-primary-button-active-background":
    "var(--ck-gardens-primary-button-active-background)",
  "--ck-primary-button-box-shadow":
    "var(--ck-gardens-primary-button-box-shadow)",
  "--ck-primary-button-border-radius": "8px",
  "--ck-secondary-button-color": "var(--ck-gardens-secondary-button-color)",
  "--ck-secondary-button-background":
    "var(--ck-gardens-secondary-button-background)",
  "--ck-secondary-button-hover-background":
    "var(--ck-gardens-secondary-button-hover-background)",
  "--ck-secondary-button-box-shadow":
    "var(--ck-gardens-secondary-button-box-shadow)",
  "--ck-secondary-button-border-radius": "8px",
  "--ck-tertiary-button-background":
    "var(--ck-gardens-tertiary-button-background)",
  "--ck-focus-color": "var(--ck-gardens-focus-color)",
  "--ck-tooltip-background": "var(--ck-gardens-tooltip-background)",
  "--ck-tooltip-background-secondary":
    "var(--ck-gardens-tooltip-background-secondary)",
  "--ck-tooltip-color": "var(--ck-gardens-tooltip-color)",
  "--ck-tooltip-shadow": "var(--ck-gardens-tooltip-shadow)",
  "--ck-dropdown-button-color": "var(--ck-gardens-dropdown-button-color)",
  "--ck-dropdown-button-background":
    "var(--ck-gardens-dropdown-button-background)",
  "--ck-dropdown-button-hover-color":
    "var(--ck-gardens-dropdown-button-hover-color)",
  "--ck-dropdown-button-hover-background":
    "var(--ck-gardens-dropdown-button-hover-background)",
  "--ck-dropdown-button-box-shadow":
    "var(--ck-gardens-dropdown-button-box-shadow)",
  "--ck-qr-dot-color": "var(--ck-gardens-qr-dot-color)",
  "--ck-qr-border-color": "var(--ck-gardens-qr-border-color)",
  "--ck-qr-background": "var(--ck-gardens-qr-background)",
  "--ck-copytoclipboard-stroke": "var(--ck-gardens-copytoclipboard-stroke)",
};

const shouldRemoveStaleWalletStorageKey = (key: string) =>
  STALE_WALLET_STORAGE_EXACT_KEYS.has(key) ||
  STALE_WALLET_STORAGE_PREFIXES.some((prefix) => key.startsWith(prefix));

const removeStaleWalletStorageEntries = (storage: Storage) => {
  const keys = Array.from({ length: storage.length }, (_, index) =>
    storage.key(index),
  ).filter((key): key is string => key != null);
  const staleKeys = keys.filter(shouldRemoveStaleWalletStorageKey);

  staleKeys.forEach((key) => storage.removeItem(key));

  return staleKeys;
};

const resetStaleWalletStorageForConnectKitMigration = () => {
  if (typeof window === "undefined") {
    return;
  }

  try {
    if (window.localStorage.getItem(WALLET_STORAGE_MIGRATION_KEY) === "done") {
      return;
    }

    const localStorageKeys = removeStaleWalletStorageEntries(
      window.localStorage,
    );
    const sessionStorageKeys = removeStaleWalletStorageEntries(
      window.sessionStorage,
    );

    window.localStorage.setItem(WALLET_STORAGE_MIGRATION_KEY, "done");

    if (localStorageKeys.length > 0 || sessionStorageKeys.length > 0) {
      console.info("[wallet-migration] cleared stale wallet storage", {
        localStorageKeys,
        sessionStorageKeys,
      });
    }
  } catch (error) {
    console.info("[wallet-migration] failed to clear stale wallet storage", {
      error,
    });
  }
};

const getWalletConnectProviderSnapshot = async (provider: any) => {
  if (!provider) {
    return null;
  }

  let chainId: unknown;
  let accounts: unknown;

  try {
    chainId = await provider.request?.({ method: "eth_chainId" });
  } catch (error) {
    chainId = {
      error: error instanceof Error ? error.message : String(error),
    };
  }

  try {
    accounts = await provider.request?.({ method: "eth_accounts" });
  } catch (error) {
    accounts = {
      error: error instanceof Error ? error.message : String(error),
    };
  }

  return {
    chainId,
    accounts,
    sessionTopic: provider.session?.topic,
    sessionNamespaces: provider.session?.namespaces,
    sessionRequiredNamespaces: provider.session?.requiredNamespaces,
    sessionOptionalNamespaces: provider.session?.optionalNamespaces,
    providerChainId: provider.chainId,
    providerAccounts: provider.accounts,
  };
};

const parseWalletConnectChainId = (value: unknown) => {
  if (typeof value !== "string") {
    return undefined;
  }

  const [, chainId] = value.match(/^eip155:(\d+)/u) ?? [];
  if (!chainId) {
    return undefined;
  }

  const parsed = Number(chainId);
  return Number.isNaN(parsed) ? undefined : parsed;
};

const getWalletConnectApprovedChainIds = (provider: any) => {
  const namespaces = provider?.session?.namespaces;
  if (!namespaces) {
    return new Set<number>();
  }

  const values = Object.values(namespaces).flatMap((namespace: any) => [
    ...(Array.isArray(namespace?.chains) ? namespace.chains : []),
    ...(Array.isArray(namespace?.accounts) ? namespace.accounts : []),
  ]);

  return new Set(
    values
      .map(parseWalletConnectChainId)
      .filter((chainId): chainId is number => chainId != null),
  );
};

const createCustomConfig = (
  getRouteChain: () => Chain | undefined,
  simulatedWallet?: Address,
) => {
  const chains = getConfiguredChains(getRouteChain()) as [Chain, ...Chain[]];
  const walletConnectProjectId =
    process.env.NEXT_PUBLIC_WALLET_CONNECT_ID ?? "";
  const defaultConnectors = getDefaultConnectors({
    app: APP_METADATA,
  });
  const requiredChainWalletConnect =
    walletConnectProjectId ?
      (connectorConfig: Parameters<ReturnType<typeof walletConnect>>[0]) => {
        const connector = walletConnect({
          projectId: walletConnectProjectId,
          showQrModal: false,
          isNewChainsStale: false,
          metadata: APP_METADATA,
        })(connectorConfig);
        const connectNormally = connector.connect.bind(connector);
        connector.connect = async (params = {}) => {
          if (params.isReconnecting) {
            return connectNormally(params);
          }

          const targetChainId = params.chainId ?? getRouteChain()?.id;
          if (targetChainId != null) {
            const provider = (await connector.getProvider()) as any;
            if (
              provider?.session &&
              !getWalletConnectApprovedChainIds(provider).has(targetChainId)
            ) {
              await provider.disconnect();
            }
            if (!provider?.session) {
              const optionalChains = chains
                .filter((chain) => chain.id !== targetChainId)
                .map((chain) => chain.id);
              const displayUri = (uri: string) =>
                connectorConfig.emitter.emit("message", {
                  type: "display_uri",
                  data: uri,
                });
              provider.on?.("display_uri", displayUri);
              try {
                await provider.connect({
                  chains: [targetChainId],
                  optionalChains,
                });
              } finally {
                provider.off?.("display_uri", displayUri);
              }
            }
          }
          return connectNormally({ ...params, chainId: targetChainId });
        };
        return connector;
      }
    : undefined;
  const connectors = [
    ...defaultConnectors,
    ...(requiredChainWalletConnect ? [requiredChainWalletConnect] : []),
  ];
  const simulatedConnector =
    simulatedWallet ?
      (connectorConfig: Parameters<ReturnType<typeof mock>>[0]) => {
        const connector = mock({ accounts: [simulatedWallet] })(connectorConfig);
        return {
          ...connector,
          async getProvider(parameters?: { chainId?: number }) {
            const provider = await connector.getProvider(parameters);
            return {
              ...provider,
              request: (async (args) => {
                if (args.method === "eth_accounts") return [simulatedWallet];
                return Reflect.apply(provider.request, provider, [args]);
              }) as typeof provider.request,
            };
          },
        };
      }
    : undefined;
  const config = createConfig({
    chains,
    connectors:
      simulatedConnector ? [simulatedConnector, ...connectors] : connectors,
    transports: Object.fromEntries(
      chains.map((chain) => [
        chain.id,
        http(
          getConfigByChain(chain.id)?.rpcUrl?.trim() ??
            chain.rpcUrls.default.http[0],
        ),
      ]),
    ) as Record<number, ReturnType<typeof http>>,
    ssr: true,
  });
  return {
    config,
    simulatedConnector: config.connectors.find(
      (connector) => connector.id === "mock",
    ),
  };
};

type CustomWagmiConfig = ReturnType<typeof createCustomConfig>["config"];

type Props = {
  children: React.ReactNode;
};

const Providers = ({ children }: Props) => {
  return (
    <Suspense fallback={null}>
      <QueryParamsProvider>
        <ProvidersWithQueryParams>{children}</ProvidersWithQueryParams>
      </QueryParamsProvider>
    </Suspense>
  );
};

const ProvidersWithQueryParams = ({ children }: Props) => {
  const [queryClient] = useState(() => new QueryClient());
  const [mounted, setMounted] = useState(false);
  const chain = useChainFromPath() as Chain | undefined;
  const routeChainRef = useRef(chain);
  const queryParams = useCollectQueryParams();

  const simulatedWallet = useMemo(() => {
    const walletFromQuery = queryParams?.[QUERY_PARAMS.simulatedWallet];
    if (!walletFromQuery) {
      return undefined;
    }
    if (!isAddress(walletFromQuery)) {
      logOnce(
        "warn",
        `[Simulated Wallet] Ignoring invalid "${QUERY_PARAMS.simulatedWallet}" query param`,
        walletFromQuery,
      );
      return undefined;
    }
    return walletFromQuery as Address;
  }, [queryParams]);
  const preferredSimulatedChain = simulatedWallet ? chain : undefined;

  const [wagmiConfig, setWagmiConfig] = useState<CustomWagmiConfig | null>(
    null,
  );
  const [simulatedConnector, setSimulatedConnector] = useState<
    CustomWagmiConfig["connectors"][number] | null
  >(null);
  const [activeSimulatedWallet, setActiveSimulatedWallet] =
    useState<Address | null>(null);

  // New connections use the current route without replacing the live wallet store.
  useEffect(() => {
    routeChainRef.current = chain;
  }, [chain]);

  useEffect(() => {
    resetStaleWalletStorageForConnectKitMigration();

    const initialRouteChain = preferredSimulatedChain ?? routeChainRef.current;
    console.info("[walletconnect-debug] creating wagmi config", {
      routeChain:
        initialRouteChain ?
          { id: initialRouteChain.id, name: initialRouteChain.name }
        : undefined,
      preferredSimulatedChain:
        preferredSimulatedChain ?
          {
            id: preferredSimulatedChain.id,
            name: preferredSimulatedChain.name,
          }
        : undefined,
      configuredChains: getConfiguredChains(initialRouteChain).map(
        ({ id, name }) => ({ id, name }),
      ),
    });

    const { config, simulatedConnector: newSimulatedConnector } =
      createCustomConfig(() => routeChainRef.current, simulatedWallet);
    setWagmiConfig(config);
    setSimulatedConnector(newSimulatedConnector ?? null);
    setMounted(true);
  }, [simulatedWallet, preferredSimulatedChain]);

  useEffect(() => {
    if (!wagmiConfig) {
      return;
    }

    if (!simulatedWallet || !simulatedConnector) {
      if (activeSimulatedWallet) {
        disconnect(wagmiConfig)
          .catch((error) => {
            logOnce("warn", "[Simulated Wallet] Failed to disconnect", error);
          })
          .finally(() => setActiveSimulatedWallet(null));
      }
      return;
    }

    if (activeSimulatedWallet === simulatedWallet) {
      return;
    }

    let cancelled = false;

    connect(wagmiConfig, { connector: simulatedConnector })
      .then(() => {
        if (!cancelled) {
          setActiveSimulatedWallet(simulatedWallet);
          logOnce("info", `[Simulated Wallet] Connected as ${simulatedWallet}`);
        }
      })
      .catch((error) => {
        if (error instanceof ConnectorAlreadyConnectedError) {
          setActiveSimulatedWallet(simulatedWallet);
          return;
        }
        logOnce("error", "[Simulated Wallet] Failed to connect", error);
      });

    return () => {
      cancelled = true;
    };
  }, [activeSimulatedWallet, simulatedConnector, simulatedWallet, wagmiConfig]);

  if (!mounted || !wagmiConfig) {
    return null;
  }

  return (
    <UrqlProvider>
      <WagmiProvider config={wagmiConfig}>
        <QueryClientProvider client={queryClient}>
          <AddrethConfig>
            <ThemeProvider>
              <ThemeAware>
                <PubSubProvider>
                  {children}
                  <TribunalDisputeToasts />
                </PubSubProvider>
              </ThemeAware>
            </ThemeProvider>
          </AddrethConfig>
        </QueryClientProvider>
      </WagmiProvider>
    </UrqlProvider>
  );
};

const TopLayerToastContainer = ({ theme }: { theme: "dark" | "light" }) => {
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    // Keep the toast container mounted while its portal moves in and out of dialogs.
    const target = document.createElement("div");
    document.body.appendChild(target);
    setPortalTarget(target);
    const dialogStack = Array.from(
      document.querySelectorAll<HTMLDialogElement>("dialog[open]"),
    );
    const syncPortalTarget = () => {
      const openDialogs = dialogStack.filter(
        (dialog) => dialog.open && document.contains(dialog),
      );
      dialogStack.splice(0, dialogStack.length, ...openDialogs);
      const host = openDialogs.at(-1) ?? document.body;
      if (target.parentElement !== host) host.appendChild(target);
    };

    syncPortalTarget();
    const observer = new MutationObserver((mutations) => {
      mutations.forEach((mutation) => {
        if (
          mutation.type !== "attributes" ||
          mutation.attributeName !== "open" ||
          !(mutation.target instanceof HTMLDialogElement)
        ) {
          return;
        }

        const dialog = mutation.target;
        const existingIndex = dialogStack.indexOf(dialog);
        if (existingIndex >= 0) dialogStack.splice(existingIndex, 1);
        if (dialog.open) dialogStack.push(dialog);
      });
      syncPortalTarget();
    });
    observer.observe(document.body, {
      attributeFilter: ["open"],
      attributes: true,
      subtree: true,
    });

    return () => {
      observer.disconnect();
      target.remove();
    };
  }, []);

  if (portalTarget == null) return null;

  return createPortal(
    <ToastContainer
      style={{ zIndex: 1000 }}
      position="top-right"
      autoClose={5000}
      hideProgressBar={false}
      newestOnTop={false}
      closeOnClick
      rtl={false}
      pauseOnFocusLoss
      draggable
      pauseOnHover
      theme={theme}
      transition={Bounce}
    />,
    portalTarget,
  );
};

const ThemeAware = ({ children }: { children: React.ReactNode }) => {
  const { resolvedTheme } = useTheme();
  const chainFromPath = useChainFromPath() as Chain | undefined;

  useEffect(() => {
    console.info("[walletconnect-debug] connectkit route chain option", {
      initialChainId: chainFromPath?.id,
      routeChain:
        chainFromPath ?
          {
            id: chainFromPath.id,
            name: chainFromPath.name,
          }
        : undefined,
    });
  }, [chainFromPath]);

  return (
    <>
      <ConnectKitProvider
        mode="auto"
        theme="auto"
        customTheme={CONNECT_KIT_THEME}
        options={{
          hideNoWalletCTA: false,
          overlayBlur: 6,
          walletConnectCTA: "both",
          walletConnectName: "WalletConnect",
          initialChainId: chainFromPath?.id,
        }}
      >
        <MobileWalletConnectStatus />
        <WalletConnectRouteChainSync />
        <WalletConnectDebugLogger />
        <TransactionNotificationProvider>
          {children}
        </TransactionNotificationProvider>
      </ConnectKitProvider>
      <TopLayerToastContainer
        theme={resolvedTheme === "darkTheme" ? "dark" : "light"}
      />
    </>
  );
};

const WalletConnectRouteChainSync = () => {
  const account = useAccount();
  const { chain } = useNetwork();
  const chainFromPath = useChainFromPath() as Chain | undefined;
  const { switchNetworkAsync } = useAppSwitchNetwork();
  const lastSwitchKeyRef = useRef<string | null>(null);
  const isWalletConnect =
    account.connector?.id === "walletConnect" ||
    account.connector?.id === "walletConnectLegacy";

  useEffect(() => {
    if (
      !account.isConnected ||
      !isWalletConnect ||
      chain?.id == null ||
      chainFromPath?.id == null
    ) {
      return;
    }

    if (chain.id === chainFromPath.id) {
      lastSwitchKeyRef.current = null;
      return;
    }

    const switchKey = `${account.address ?? ""}:${chain.id}->${chainFromPath.id}`;
    if (lastSwitchKeyRef.current === switchKey) {
      return;
    }

    lastSwitchKeyRef.current = switchKey;

    console.info("[walletconnect-debug] route chain sync requested", {
      connector: {
        id: account.connector?.id,
        name: account.connector?.name,
      },
      currentChain: {
        id: chain.id,
        name: chain.name,
        unsupported: chain.unsupported,
      },
      routeChain: {
        id: chainFromPath.id,
        name: chainFromPath.name,
      },
    });

    void switchNetworkAsync(chainFromPath.id, {
      showReconnectToast: false,
    }).then((result: Chain | undefined) => {
      console.info("[walletconnect-debug] route chain sync completed", {
        targetChainId: chainFromPath.id,
        result: result ? { id: result.id, name: result.name } : undefined,
      });
    });
  }, [
    account.address,
    account.connector?.id,
    account.connector?.name,
    account.isConnected,
    chain,
    chainFromPath,
    isWalletConnect,
    switchNetworkAsync,
  ]);

  return null;
};

const WalletConnectDebugLogger = () => {
  const account = useAccount();
  const { connectors } = useConnect();
  const { chain } = useNetwork();
  const isWalletConnect =
    account.connector?.id === "walletConnect" ||
    account.connector?.id === "walletConnectLegacy";

  useEffect(() => {
    console.info("[walletconnect-debug] connector registry", {
      connectors: connectors.map((connector) => ({
        id: connector.id,
        name: connector.name,
        ready: connector.ready,
        chains: ((connector as { chains?: Chain[] }).chains ?? []).map(
          (connectorChain) => ({
            id: connectorChain.id,
            name: connectorChain.name,
          }),
        ),
        options:
          (
            connector.id === "walletConnect" ||
            connector.id === "walletConnectLegacy"
          ) ?
            {
              isNewChainsStale: (
                connector as { options?: { isNewChainsStale?: unknown } }
              ).options?.isNewChainsStale,
              showQrModal: (
                connector as { options?: { showQrModal?: unknown } }
              ).options?.showQrModal,
            }
          : undefined,
      })),
    });
  }, [connectors]);

  useEffect(() => {
    console.info("[walletconnect-debug] wagmi account/network state", {
      status: account.status,
      isConnected: account.isConnected,
      isConnecting: account.isConnecting,
      isReconnecting: account.isReconnecting,
      connector:
        account.connector ?
          {
            id: account.connector.id,
            name: account.connector.name,
            ready: account.connector.ready,
          }
        : undefined,
      address: account.address,
      chain:
        chain ?
          {
            id: chain.id,
            name: chain.name,
            unsupported: chain.unsupported,
          }
        : undefined,
    });
  }, [
    account.address,
    account.connector,
    account.isConnected,
    account.isConnecting,
    account.isReconnecting,
    account.status,
    chain,
  ]);

  useEffect(() => {
    const connector = account.connector;
    if (
      !isWalletConnect ||
      account.status !== "connected" ||
      typeof connector?.getProvider !== "function"
    ) {
      return;
    }

    let cancelled = false;
    const cleanupListeners: Array<() => void> = [];

    void Promise.resolve()
      .then(() => connector.getProvider())
      .then(async (provider) => {
        if (cancelled) {
          return;
        }

        console.info("[walletconnect-debug] provider snapshot", {
          connector: {
            id: account.connector?.id,
            name: account.connector?.name,
          },
          snapshot: await getWalletConnectProviderSnapshot(provider),
        });
        if (cancelled) return;

        const subscribe = (eventName: string) => {
          const handler = async (...args: unknown[]) => {
            console.info("[walletconnect-debug] provider event", {
              eventName,
              args,
              snapshot: await getWalletConnectProviderSnapshot(provider),
            });
          };

          (provider as any).on?.(eventName, handler);
          cleanupListeners.push(() => {
            (provider as any).removeListener?.(eventName, handler);
            (provider as any).off?.(eventName, handler);
          });
        };

        [
          "connect",
          "disconnect",
          "accountsChanged",
          "chainChanged",
          "session_event",
          "session_update",
          "session_delete",
          "display_uri",
        ].forEach(subscribe);
      })
      .catch((error) => {
        if (!cancelled) {
          console.info("[walletconnect-debug] provider inspection failed", {
            connector: {
              id: account.connector?.id,
              name: account.connector?.name,
            },
            error: error instanceof Error ? error.message : String(error),
          });
        }
      });

    return () => {
      cancelled = true;
      cleanupListeners.forEach((cleanup) => cleanup());
    };
  }, [account.connector, account.status, isWalletConnect]);

  return null;
};

const MobileWalletConnectStatus = () => {
  const account = useAccount();
  const { open: connectModalOpen, setOpen: setConnectModalOpen } = useModal();
  const [walletChoice, setWalletChoice] =
    useState<WalletConnectDeepLinkChoice | null>(null);
  const [hasReturnedFromWallet, setHasReturnedFromWallet] = useState(false);

  useEffect(() => {
    if (!connectModalOpen || !isMobileBrowser()) {
      if (!account.isConnecting && !account.isReconnecting) {
        setWalletChoice(null);
        setHasReturnedFromWallet(false);
      }
      return;
    }

    const handleVisibilityChange = () => {
      if (document.visibilityState === "hidden") {
        const choice = getWalletConnectDeepLinkChoice();
        if (choice) {
          setWalletChoice(choice);
          setHasReturnedFromWallet(false);
        }
        return;
      }

      if (document.visibilityState === "visible") {
        const choice = getWalletConnectDeepLinkChoice();
        if (choice) {
          setWalletChoice(choice);
          setHasReturnedFromWallet(true);
        }
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [
    account.isConnecting,
    account.isReconnecting,
    connectModalOpen,
    setWalletChoice,
  ]);

  useEffect(() => {
    if (account.isConnected) {
      setWalletChoice(null);
      setHasReturnedFromWallet(false);
      setConnectModalOpen(false);
    }
  }, [account.isConnected, setConnectModalOpen]);

  useEffect(() => {
    if (
      connectModalOpen &&
      isMobileBrowser() &&
      (account.isConnecting || account.isReconnecting)
    ) {
      const choice = getWalletConnectDeepLinkChoice();
      if (choice) {
        setWalletChoice(choice);
      }
    }
  }, [account.isConnecting, account.isReconnecting, connectModalOpen]);

  const handleRetry = useCallback(() => {
    const choice = walletChoice ?? getWalletConnectDeepLinkChoice();
    if (!choice) {
      return;
    }
    setWalletChoice(choice);
    setHasReturnedFromWallet(false);
    window.open(choice.href, "_self");
  }, [walletChoice]);

  const handleChooseAnotherWallet = useCallback(() => {
    setWalletChoice(null);
    setHasReturnedFromWallet(false);
    setConnectModalOpen(true);
  }, [setConnectModalOpen]);

  const showConnectingStatus = Boolean(
    connectModalOpen &&
      walletChoice != null &&
      !account.isConnected &&
      isMobileBrowser() &&
      (hasReturnedFromWallet || account.isConnecting || account.isReconnecting),
  );

  if (!showConnectingStatus || walletChoice == null) {
    return null;
  }

  return (
    <div
      className="fixed inset-0 z-[10000] flex items-center justify-center bg-neutral-content/50 px-4 backdrop-blur-sm dark:bg-black/70"
      role="dialog"
      aria-modal="true"
      aria-labelledby="mobile-wallet-connect-title"
    >
      <div className="w-full max-w-sm rounded-2xl border border-neutral-soft bg-neutral p-5 text-neutral-content shadow-2xl dark:border-neutral-soft-dark">
        <div className="flex flex-col items-center gap-4 text-center">
          <span className="loading loading-spinner loading-md text-primary" />
          <div className="flex flex-col gap-2">
            <h2
              id="mobile-wallet-connect-title"
              className="text-lg font-semibold"
            >
              Connecting wallet
            </h2>
            <p className="text-sm text-neutral-soft-content">
              Approve the connection in {walletChoice.label}, then return to
              Gardens.
            </p>
          </div>
          <div className="flex w-full flex-col gap-2">
            <button
              type="button"
              className="w-full rounded-lg bg-primary-button px-4 py-2 text-sm font-medium text-neutral-inverted-content transition hover:bg-primary-hover-content dark:bg-primary-dark-base dark:hover:bg-primary-dark-hover"
              onClick={handleRetry}
            >
              Retry
            </button>
            <button
              type="button"
              className="w-full rounded-lg border border-neutral-soft px-4 py-2 text-sm font-medium text-neutral-content transition hover:border-primary-content hover:text-primary-content dark:border-white/15 dark:text-neutral-inverted-content"
              onClick={handleChooseAnotherWallet}
            >
              Choose another wallet
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

export default Providers;
