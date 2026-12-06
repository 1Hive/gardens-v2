import { Address } from "viem";
import { useState, useEffect, useCallback } from "react";
import { TransactionReceipt } from "viem";
import { useAccount } from "@/hooks/wagmiV2Compatibility";
import { useContractWriteWithConfirmations } from "./useContractWriteWithConfirmations";
import { TransactionProps } from "@/components/TransactionModal";
import { usePubSubContext } from "@/contexts/pubsub.context";
import { registryCommunityAbi } from "@/src/generated";
import { abiWithErrors } from "@/utils/abi";
import { CovenantSignature } from "@/utils/covenantSignatureStorage";
import { getTxMessage } from "@/utils/transactionMessages";

export function useHandleRegistration(
  communityAddress: Address,
  communityName: string,
  urlChainId: number | undefined,
  registrationStakeAmount?: bigint,
): {
  registrationTxProps: TransactionProps;
  handleRegistration: (covenantSig?: CovenantSignature) => void;
  resetState: () => void;
  onRegistrationConfirmed: (receipt: TransactionReceipt) => void;
} {
  const [registrationTxProps, setRegistrationTxProps] =
    useState<TransactionProps>(() => ({
      contractName: `Register in ${communityName}`,
      message: getTxMessage("idle"),
      status: "idle",
    }));

  const { address } = useAccount();
  const { publishAfterIndexed } = usePubSubContext();
  const onRegistrationConfirmed = useCallback(
    (receipt: TransactionReceipt) => {
      publishAfterIndexed(
        receipt,
        {
          topic: "member",
          type: "add",
          containerId: communityAddress,
          function: "stakeAndRegisterMember",
          id: address,
          chainId: urlChainId,
        },
        address ?
          {
            optimistic: {
              kind: "community-member",
              communityId: communityAddress,
              memberAddress: address,
              isRegistered: true,
              stakedTokens: registrationStakeAmount?.toString(),
            },
          }
        : undefined,
      );
    },
    [
      address,
      publishAfterIndexed,
      communityAddress,
      urlChainId,
      registrationStakeAmount,
    ],
  );

  const {
    write: writeRegisterMember,
    transactionStatus: registerMemberTxStatus,
    error: registerMemberTxError,
    transactionData,
  } = useContractWriteWithConfirmations({
    address: communityAddress,
    abi: abiWithErrors(registryCommunityAbi),
    functionName: "stakeAndRegisterMember",
    args: [""],
    contractName: "Registry Community",
    chainId: urlChainId,
    showNotification: false,
    showSuccessNotification: true,
    onConfirmations: onRegistrationConfirmed,
  });

  useEffect(() => {
    setRegistrationTxProps((prev) => ({
      ...prev,
      message: getTxMessage(registerMemberTxStatus, registerMemberTxError),
      status: registerMemberTxStatus ?? "idle",
      txHash: transactionData?.hash,
    }));
  }, [registerMemberTxStatus, registerMemberTxError, transactionData?.hash]);

  const handleRegistration = useCallback(
    (covenantSig?: CovenantSignature) => {
      writeRegisterMember({
        args: [covenantSig ?? "0x"],
      });
    },
    [writeRegisterMember],
  );

  const resetState = useCallback(() => {
    setRegistrationTxProps({
      contractName: `Register in ${communityName}`,
      message: getTxMessage("idle"),
      status: "idle",
    });
  }, [communityName]);

  return {
    registrationTxProps,
    handleRegistration,
    resetState,
    onRegistrationConfirmed,
  };
}
