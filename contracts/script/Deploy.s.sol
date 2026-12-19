// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {Counter} from "../src/Counter.sol";

/// Usage (from contracts/):
///   forge script script/Deploy.s.sol --rpc-url monad_testnet --broadcast --account monad-deployer
/// or, with the key from ../.env:
///   forge script script/Deploy.s.sol --rpc-url monad_testnet --broadcast --private-key $PRIVATE_KEY
contract Deploy is Script {
    function run() external returns (Counter counter) {
        vm.startBroadcast();
        counter = new Counter();
        vm.stopBroadcast();
        console.log("Counter deployed at", address(counter));
    }
}
