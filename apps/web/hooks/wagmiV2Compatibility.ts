import { useEffect, useMemo, useRef } from "react";
import { erc20Abi, formatUnits, zeroAddress } from "viem";
import {
  useAccount,
  useBalance as useWagmiBalance,
  useConfig,
  useEnsAddress as useWagmiEnsAddress,
  useEnsAvatar as useWagmiEnsAvatar,
  useEnsName as useWagmiEnsName,
  useReadContract,
  useReadContracts,
  useSwitchChain,
  useWaitForTransactionReceipt,
} from "wagmi";

export * from "wagmi";

// The application can move legacy read call sites to the v2 options shape
// separately. All writes and wallet configuration use wagmi v2 directly.
export function useContractRead(options: any): any {
  const { enabled, watch, onError, onSuccess, cacheTime, ...request } = options;
  const result = useReadContract({
    ...request,
    query: {
      enabled,
      gcTime: cacheTime,
      refetchInterval: watch ? 12_000 : undefined,
    },
  } as any);
  const callbacks = useRef({ onError, onSuccess });
  callbacks.current = { onError, onSuccess };
  useEffect(() => {
    if (result.error) callbacks.current.onError?.(result.error);
  }, [result.error]);
  useEffect(() => {
    if (result.data != null) callbacks.current.onSuccess?.(result.data);
  }, [result.data]);
  return result;
}

export function useContractReads(options: any): any {
  const { enabled, watch, ...request } = options;
  return useReadContracts({
    ...request,
    query: { enabled, refetchInterval: watch ? 12_000 : undefined },
  } as any);
}

export function useBalance(options: any): any {
  const { enabled, watch, formatUnits: unit, ...request } = options;
  const result = useWagmiBalance({
    ...request,
    query: { enabled, refetchInterval: watch ? 12_000 : undefined },
  } as any);
  return useMemo(
    () => ({
      ...result,
      data:
        result.data == null ?
          undefined
        : {
            ...result.data,
            formatted: formatUnits(
              result.data.value,
              typeof unit === "number" ? unit
              : unit === "wei" ? 0
              : result.data.decimals,
            ),
          },
    }),
    [result],
  );
}

export function useToken(options: any): any {
  const { address, chainId, enabled = true } = options;
  const result = useReadContracts({
    chainId,
    allowFailure: false,
    contracts: [
      {
        chainId,
        address: address ?? zeroAddress,
        abi: erc20Abi,
        functionName: "symbol",
      },
      {
        chainId,
        address: address ?? zeroAddress,
        abi: erc20Abi,
        functionName: "decimals",
      },
      {
        chainId,
        address: address ?? zeroAddress,
        abi: erc20Abi,
        functionName: "name",
      },
      {
        chainId,
        address: address ?? zeroAddress,
        abi: erc20Abi,
        functionName: "totalSupply",
      },
    ],
    query: { enabled: enabled && !!address },
  } as any);
  const values = result.data as [string, number, string, bigint] | undefined;
  return {
    ...result,
    data:
      values == null ? undefined : (
        {
          address,
          symbol: values[0],
          decimals: values[1],
          name: values[2],
          totalSupply: {
            value: values[3],
            formatted: formatUnits(values[3], values[1]),
          },
        }
      ),
  };
}

export function useNetwork(): any {
  const account = useAccount();
  const config = useConfig();
  return {
    chain:
      account.chain == null ?
        undefined
      : {
          ...account.chain,
          unsupported: !config.chains.some(
            (chain) => chain.id === account.chainId,
          ),
        },
    chains: config.chains,
  };
}

export function useSwitchNetwork(): any {
  const result = useSwitchChain();
  return {
    ...result,
    switchNetwork: (chainId: number) => result.switchChain({ chainId }),
    switchNetworkAsync: (chainId: number) =>
      result.switchChainAsync({ chainId }),
    isLoading: result.isPending,
  };
}

export function useWaitForTransaction(options: any): any {
  const { enabled, ...request } = options;
  const result = useWaitForTransactionReceipt({
    ...request,
    query: { enabled },
  } as any);
  return {
    ...result,
    status:
      !enabled || !request.hash ? "idle"
      : result.status === "pending" ? "loading"
      : result.status,
    isLoading: !!enabled && !!request.hash && result.isPending,
  };
}

export function useEnsAddress(options: any): any {
  const { enabled, cacheTime, ...request } = options;
  return useWagmiEnsAddress({
    ...request,
    query: { enabled, gcTime: cacheTime },
  } as any);
}

export function useEnsAvatar(options: any): any {
  const { enabled, cacheTime, staleTime, ...request } = options;
  return useWagmiEnsAvatar({
    ...request,
    query: { enabled, gcTime: cacheTime, staleTime },
  } as any);
}

export function useEnsName(options: any): any {
  const { enabled, cacheTime, staleTime, ...request } = options;
  return useWagmiEnsName({
    ...request,
    query: { enabled, gcTime: cacheTime, staleTime },
  } as any);
}
