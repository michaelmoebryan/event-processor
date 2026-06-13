// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {DeployItemRegistry} from "../script/DeployItemRegistry.s.sol";
import {ItemRegistry} from "../src/ItemRegistry.sol";

contract DeployItemRegistryTest {
    function testRunDeploysUsableRegistry() public {
        DeployItemRegistry deployer = new DeployItemRegistry();

        ItemRegistry registry = deployer.run();

        require(address(registry).code.length > 0, "registry not deployed");
        require(registry.createItem("deployed item") == 1, "registry unusable");
    }
}
