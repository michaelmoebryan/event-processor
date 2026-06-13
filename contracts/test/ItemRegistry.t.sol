// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

import {ItemRegistry} from "../src/ItemRegistry.sol";

interface Vm {
    function expectEmit(
        bool checkTopic1,
        bool checkTopic2,
        bool checkTopic3,
        bool checkData,
        address emitter
    ) external;

    function expectRevert(bytes4 selector) external;
    function prank(address sender) external;
    function warp(uint256 timestamp) external;
}

contract ItemRegistryTest {
    event ItemCreated(
        uint256 indexed itemId, address indexed creator, string name, uint256 createdAt
    );

    Vm private constant vm = Vm(address(uint160(uint256(keccak256("hevm cheat code")))));
    address private constant CREATOR = address(0xCAFE);

    ItemRegistry private registry;

    function setUp() public {
        registry = new ItemRegistry();
    }

    function testCreateItemEmitsEventAndReturnsId() public {
        vm.warp(1_700_000_000);
        vm.expectEmit(true, true, false, true, address(registry));
        emit ItemCreated(1, CREATOR, "first item", 1_700_000_000);

        vm.prank(CREATOR);
        uint256 itemId = registry.createItem("first item");

        assertEq(itemId, 1);
    }

    function testCreateItemIncrementsIds() public {
        assertEq(registry.createItem("first"), 1);
        assertEq(registry.createItem("second"), 2);
    }

    function testCreateItemRejectsEmptyName() public {
        vm.expectRevert(ItemRegistry.ItemNameEmpty.selector);
        registry.createItem("");
    }

    function testCreateItemRejectsNameLongerThan128Bytes() public {
        vm.expectRevert(ItemRegistry.ItemNameTooLong.selector);
        registry.createItem(new string(129));
    }

    function assertEq(uint256 actual, uint256 expected) private pure {
        require(actual == expected, "assertion failed");
    }
}
