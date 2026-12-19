// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {ProvenRisk} from "../src/ProvenRisk.sol";
import {DemoConfig} from "./DemoConfig.sol";

/// Deploys ProvenRisk with the demo config and funds the bounty pool.
///   forge script script/DeployProvenRisk.s.sol --rpc-url monad_testnet --broadcast --private-key $PRIVATE_KEY
/// BOUNTY_POOL (wei) sets the initial funding; default 0.2 MON (four bounties).
contract DeployProvenRisk is Script {
    function run() external returns (ProvenRisk pr) {
        uint256 pool = vm.envOr("BOUNTY_POOL", uint256(0.2 ether));
        vm.startBroadcast();
        pr = new ProvenRisk{value: pool}(DemoConfig.get());
        vm.stopBroadcast();
        console.log("ProvenRisk deployed at", address(pr));
        console.log("bounty pool (wei)", pool);
    }
}
