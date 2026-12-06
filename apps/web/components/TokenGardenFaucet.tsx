"use client";

import React, { useState } from "react";
import { Address, formatUnits, parseAbi } from "viem";
import { TokenGarden } from "#/subgraph/.graphclient";
import { isProd } from "@/configs/isProd";
import { useChainIdFromPath } from "@/hooks/useChainIdFromPath";
import { useContractWriteWithConfirmations } from "@/hooks/useContractWriteWithConfirmations";
import { useAccount } from "@/hooks/wagmiV2Compatibility";

interface FaucetProps {
  token: Pick<TokenGarden, "address" | "decimals" | "symbol">;
}

const MINT_AMMOUNT = 1000n;

export function TokenGardenFaucet({ token }: FaucetProps) {
  const urlChainId = useChainIdFromPath();
  const { address: connectedAccount } = useAccount();
  const [isLoading, setIsLoading] = useState(false);

  const mintAmount = MINT_AMMOUNT * 10n ** BigInt(token.decimals);

  const erc20MintAbi = ["function mint(address to, uint256 amount) public"];
  const { writeAsync } = useContractWriteWithConfirmations({
    address: token.address as Address,
    abi: parseAbi(erc20MintAbi),
    functionName: "mint",
    contractName: "Token faucet",
    chainId: urlChainId,
    account: connectedAccount,
    onSuccess: () => {
      const formattedAmount = formatUnits(mintAmount, token.decimals);
      console.debug(
        `⛽: Minted ${formattedAmount} tokens to ${connectedAccount}!`,
      );
    },
    onSettled: () => {
      setIsLoading(false);
    },
  });

  const requestTokens = async () => {
    if (!connectedAccount) {
      return;
    }
    if (!connectedAccount) {
      console.warn("⛽: No connected account");
      return;
    }
    try {
      setIsLoading(true);
      const tx = await writeAsync?.({
        args: [connectedAccount, mintAmount],
      });
      if (tx?.hash) {
        console.debug(`⛽: Transaction sent: ${tx.hash}`);
      } else {
        console.warn("⛽: Transaction could not be prepared.");
      }
    } catch (error) {
      console.error(
        "⛽:",
        error instanceof Error ? error.message : "Unknown error",
      );
    }
  };

  if (isProd) {
    return <></>;
  }

  return connectedAccount ?
      <div className="fixed bottom-0 left-2 pb-3">
        <button
          onClick={() => requestTokens()}
          disabled={isLoading}
          title={`Get some test ${token.symbol}`}
        >
          {isLoading ?
            <div className="loading-spinner" />
          : "⛽"}
        </button>
      </div>
    : <></>;
}
