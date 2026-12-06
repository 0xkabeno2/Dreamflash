// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import "forge-std/Test.sol";
import "../src/DreamflashExecutor.sol";

interface IPoolFull {
    function supply(address asset, uint256 amount, address onBehalfOf, uint16 referralCode) external;
    function borrow(address asset, uint256 amount, uint256 interestRateMode, uint16 referralCode, address onBehalfOf) external;
    function getUserAccountData(address user)
        external
        view
        returns (uint256, uint256, uint256, uint256, uint256, uint256 healthFactor);
}

interface IProviderFull {
    function getPool() external view returns (address);
    function getPriceOracle() external view returns (address);
}

interface IOracle {
    function getAssetPrice(address) external view returns (uint256);
}

/// Fork test on Base mainnet state. No real transaction is sent anywhere.
contract DreamflashExecutorBaseFork is Test {
    address constant PROVIDER = 0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D;
    address constant ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    DreamflashExecutor exec;
    IPoolFull pool;
    address oracle;
    address borrower = makeAddr("borrower");
    address firer = makeAddr("anyImportedWallet");

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")));
        exec = new DreamflashExecutor(IPoolAddressesProvider(PROVIDER), ISwapRouter02(ROUTER));
        pool = IPoolFull(IProviderFull(PROVIDER).getPool());
        oracle = IProviderFull(PROVIDER).getPriceOracle();

        // Borrower: 10 WETH collateral (big enough that a partial liquidation leaves no dust under Aave 3.3), borrows ~75% of its value in USDC.
        deal(WETH, borrower, 10 ether);
        vm.startPrank(borrower);
        IERC20(WETH).approve(address(pool), type(uint256).max);
        pool.supply(WETH, 10 ether, borrower, 0);
        uint256 ethUsd = IOracle(oracle).getAssetPrice(WETH); // 8 decimals
        uint256 borrowUsdc = (ethUsd * 10 * 75) / 100 / 100; // 10 ETH, 75%, 8 -> 6 decimals
        pool.borrow(USDC, borrowUsdc, 2, 0, borrower);
        vm.stopPrank();
    }

    function _crashEth(uint256 pct) internal {
        uint256 p = IOracle(oracle).getAssetPrice(WETH);
        vm.mockCall(oracle, abi.encodeWithSelector(IOracle.getAssetPrice.selector, WETH), abi.encode((p * (100 - pct)) / 100));
    }

    function test_healthyPositionCannotBeFired() public {
        (, , , , , uint256 hf) = pool.getUserAccountData(borrower);
        assertGt(hf, 1e18);
        vm.prank(firer);
        vm.expectRevert();
        exec.fire(WETH, USDC, borrower, 100e6, 500, 0);
    }

    function test_liquidationPaysTheCaller() public {
        _crashEth(15);
        (, , , , , uint256 hf) = pool.getUserAccountData(borrower);
        assertLt(hf, 1e18, "position should be liquidatable");

        uint256 beforeBal = IERC20(USDC).balanceOf(firer);
        vm.prank(firer);
        uint256 profit = exec.fire(WETH, USDC, borrower, 200e6, 500, 1e6);
        assertGt(profit, 1e6, "should clear the minimum profit");
        assertEq(IERC20(USDC).balanceOf(firer) - beforeBal, profit, "profit goes to whoever fired");
        assertEq(IERC20(USDC).balanceOf(address(exec)), 0, "contract keeps nothing");
        assertEq(IERC20(WETH).balanceOf(address(exec)), 0, "no collateral left behind");
        console2.log("profit (USDC 6dp)", profit);
    }

    function test_anyWalletCanFire() public {
        _crashEth(15);
        address other = makeAddr("futureImport");
        vm.prank(other);
        uint256 profit = exec.fire(WETH, USDC, borrower, 100e6, 500, 0);
        assertEq(IERC20(USDC).balanceOf(other), profit);
    }

    function test_revertsBelowMinProfit() public {
        _crashEth(15);
        vm.prank(firer);
        vm.expectRevert();
        exec.fire(WETH, USDC, borrower, 100e6, 500, 1_000_000e6);
    }

    function test_callbackOnlyFromPool() public {
        vm.expectRevert(DreamflashExecutor.NotPool.selector);
        exec.executeOperation(USDC, 1, 0, address(exec), "");
    }
}
