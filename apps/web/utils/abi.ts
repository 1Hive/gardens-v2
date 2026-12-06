import { AbiFunction } from "abitype";
import { Abi } from "viem";
import {
  superfluidCFAv1ForwarderAbi,
  superTokenABI,
  superTokenFactoryAbi,
  safeABI,
} from "@/src/customAbis";
import {
  alloAbi,
  cvStrategyAbi,
  erc20Abi,
  passportScorerAbi,
  registryCommunityAbi,
  registryFactoryAbi,
} from "@/src/generated";

const FuncFilterError = (item: { type: string }) => item.type === "error";

// merge abi errors
const errorsABI = [
  ...alloAbi.filter(FuncFilterError),
  ...cvStrategyAbi.filter(FuncFilterError),
  ...registryCommunityAbi.filter(FuncFilterError),
  ...registryFactoryAbi.filter(FuncFilterError),
  ...erc20Abi.filter(FuncFilterError),
  ...safeABI.filter(FuncFilterError),
  ...passportScorerAbi.filter(FuncFilterError),
  ...superTokenABI.filter(FuncFilterError),
  ...superfluidCFAv1ForwarderAbi.filter(FuncFilterError),
  ...superTokenFactoryAbi.filter(FuncFilterError),
];

export function abiWithErrors<TAbi extends Abi>(abi: TAbi) {
  return [...abi, ...errorsABI];
}

export function filterFunctionFromABI<
  TAbi extends Abi,
  TAbiItem extends TAbi[number] & AbiFunction,
>(abi: TAbi, selector: (abiItem: TAbiItem) => boolean): TAbi {
  const filtered = abi.filter((abiItem) => {
    if (abiItem.type !== "function") return false;
    return selector(abiItem as TAbiItem);
  }) as unknown as TAbi;
  return filtered;
}
