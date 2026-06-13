// SPDX-License-Identifier: MIT
pragma solidity 0.8.30;

contract ItemRegistry {
    error ItemNameEmpty();
    error ItemNameTooLong();

    event ItemCreated(
        uint256 indexed itemId, address indexed creator, string name, uint256 createdAt
    );

    uint256 private nextItemId = 1;

    function createItem(string calldata name) external returns (uint256 itemId) {
        uint256 nameLength = bytes(name).length;
        if (nameLength == 0) revert ItemNameEmpty();
        if (nameLength > 128) revert ItemNameTooLong();

        itemId = nextItemId;
        nextItemId = itemId + 1;

        emit ItemCreated(itemId, msg.sender, name, block.timestamp);
    }
}
