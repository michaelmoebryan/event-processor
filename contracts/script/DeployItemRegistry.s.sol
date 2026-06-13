// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ItemRegistry} from "../src/ItemRegistry.sol";

interface Vm {
    function startBroadcast() external;
    function stopBroadcast() external;
}

contract DeployItemRegistry {
    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));

    function run() external returns (ItemRegistry registry) {
        vm.startBroadcast();
        registry = new ItemRegistry();
        vm.stopBroadcast();
    }
}
