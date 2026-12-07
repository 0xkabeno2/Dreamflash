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

interface IERC20Meta {
    function decimals() external view returns (uint8);
}

/// Shared liquidation fork test. Each chain plugs in its Aave provider, router and a deep pair.
/// Forks mainnet state locally; no real transaction is sent anywhere.
abstract contract LiquidationFork is Test {
    DreamflashExecutor exec;
    IPoolFull pool;
    address oracle;
    address borrower = makeAddr("borrower");
    address firer = makeAddr("anyImportedWallet");

    function rpc() internal view virtual returns (string memory);
    function providerAddr() internal pure virtual returns (address);
    function router() internal pure virtual returns (address);
    function coll() internal pure virtual returns (address);
    function debt() internal pure virtual returns (address);
    function fee() internal pure virtual returns (uint24);

    uint256 collAmt = 10 ether;
    /// Share of collateral value borrowed (must stay under the reserve's LTV).
    uint256 borrowPct = 75;
    /// Oracle drop that makes the position liquidatable.
    uint256 crashPct = 15;

    function setUp() public virtual {
        vm.createSelectFork(rpc());
        exec = new DreamflashExecutor(IPoolAddressesProvider(providerAddr()));
        pool = IPoolFull(IProviderFull(providerAddr()).getPool());
        oracle = IProviderFull(providerAddr()).getPriceOracle();

        deal(coll(), borrower, collAmt);
        vm.startPrank(borrower);
        IERC20(coll()).approve(address(pool), type(uint256).max);
        pool.supply(coll(), collAmt, borrower, 0);
        uint256 pc = IOracle(oracle).getAssetPrice(coll());
        uint256 pd = IOracle(oracle).getAssetPrice(debt());
        uint8 cd = IERC20Meta(coll()).decimals();
        uint8 dd = IERC20Meta(debt()).decimals();
        uint256 borrowAmt = (collAmt * pc * borrowPct * (10 ** dd)) / (100 * pd * (10 ** cd));
        pool.borrow(debt(), borrowAmt, 2, 0, borrower);
        vm.stopPrank();
    }

    function usdOfDebt(uint256 usd) internal view returns (uint256) {
        uint256 pd = IOracle(oracle).getAssetPrice(debt());
        return (usd * 1e8 * (10 ** IERC20Meta(debt()).decimals())) / pd;
    }

    function _crash(uint256 pct) internal {
        uint256 p = IOracle(oracle).getAssetPrice(coll());
        vm.mockCall(oracle, abi.encodeWithSelector(IOracle.getAssetPrice.selector, coll()), abi.encode((p * (100 - pct)) / 100));
    }

    function test_healthyPositionCannotBeFired() public {
        (, , , , , uint256 hf) = pool.getUserAccountData(borrower);
        assertGt(hf, 1e18);
        uint256 amt = usdOfDebt(100);
        vm.prank(firer);
        vm.expectRevert();
        exec.fire(coll(), debt(), borrower, amt, router(), fee(), 0);
    }

    function test_liquidationPaysTheCaller() public {
        _crash(crashPct);
        (, , , , , uint256 hf) = pool.getUserAccountData(borrower);
        assertLt(hf, 1e18, "position should be liquidatable");
        uint256 beforeBal = IERC20(debt()).balanceOf(firer);
        uint256 amt = usdOfDebt(200);
        uint256 minP = usdOfDebt(1);
        vm.prank(firer);
        uint256 profit = exec.fire(coll(), debt(), borrower, amt, router(), fee(), minP);
        assertGt(profit, minP, "should clear the minimum profit");
        assertEq(IERC20(debt()).balanceOf(firer) - beforeBal, profit, "profit goes to whoever fired");
        assertEq(IERC20(debt()).balanceOf(address(exec)), 0, "contract keeps nothing");
        assertEq(IERC20(coll()).balanceOf(address(exec)), 0, "no collateral left behind");
        console2.log("profit (debt units)", profit);
    }

    function test_revertsBelowMinProfit() public {
        _crash(crashPct);
        uint256 amt = usdOfDebt(100);
        uint256 minP = usdOfDebt(1_000_000);
        vm.prank(firer);
        vm.expectRevert();
        exec.fire(coll(), debt(), borrower, amt, router(), fee(), minP);
    }

    function test_callbackOnlyFromPool() public {
        vm.expectRevert(DreamflashExecutor.NotPool.selector);
        exec.executeOperation(debt(), 1, 0, address(exec), "");
    }
}

contract BaseLiquidationFork is LiquidationFork {
    function rpc() internal view override returns (string memory) { return vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")); }
    function providerAddr() internal pure override returns (address) { return 0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D; }
    function router() internal pure override returns (address) { return 0x2626664c2603336E57B271c5C0b26F421741e481; }
    function coll() internal pure override returns (address) { return 0x4200000000000000000000000000000000000006; }
    function debt() internal pure override returns (address) { return 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913; }
    function fee() internal pure override returns (uint24) { return 500; }

    function test_anyWalletCanFire() public {
        _crash(15);
        address other = makeAddr("futureImport");
        vm.prank(other);
        uint256 profit = exec.fire(coll(), debt(), borrower, 100e6, router(), fee(), 0);
        assertEq(IERC20(debt()).balanceOf(other), profit);
    }
}

contract ArbitrumLiquidationFork is LiquidationFork {
    function rpc() internal view override returns (string memory) { return vm.envOr("ARB_RPC", string("https://arbitrum-one-rpc.publicnode.com")); }
    function providerAddr() internal pure override returns (address) { return 0xa97684ead0e402dC232d5A977953DF7ECBaB3CDb; }
    function router() internal pure override returns (address) { return 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45; }
    function coll() internal pure override returns (address) { return 0x82aF49447D8a07e3bd95BD0d56f35241523fBab1; }
    function debt() internal pure override returns (address) { return 0xaf88d065e77c8cC2239327C5EDb3A432268e5831; }
    function fee() internal pure override returns (uint24) { return 500; }
}

contract EthereumLiquidationFork is LiquidationFork {
    function rpc() internal view override returns (string memory) { return vm.envOr("ETH_RPC", string("https://ethereum-rpc.publicnode.com")); }
    function providerAddr() internal pure override returns (address) { return 0x2f39d218133AFaB8F2B819B1066c7E434Ad94E9e; }
    function router() internal pure override returns (address) { return 0x68b3465833fb72A70ecDF485E0e4C7bD8665Fc45; }
    function coll() internal pure override returns (address) { return 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2; }
    function debt() internal pure override returns (address) { return 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48; }
    function fee() internal pure override returns (uint24) { return 500; }
}

contract BnbLiquidationFork is LiquidationFork {
    function rpc() internal view override returns (string memory) { return vm.envOr("BNB_RPC", string("https://bsc-rpc.publicnode.com")); }
    function providerAddr() internal pure override returns (address) { return 0xff75B6da14FfbbfD355Daf7a2731456b3562Ba6D; }
    // PancakeSwap SmartRouter: deepest WBNB/USDT liquidity on BNB Chain.
    function router() internal pure override returns (address) { return 0x13f4EA83D0bd40E75C8222255bc855a974568Dd4; }
    function coll() internal pure override returns (address) { return 0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c; }
    function debt() internal pure override returns (address) { return 0x55d398326f99059fF775485246999027B3197955; }
    function fee() internal pure override returns (uint24) { return 500; }

    function setUp() public override {
        collAmt = 20 ether; // WBNB: keep the position well above Aave's ~$1k dust floor
        borrowPct = 55; // WBNB has a lower LTV on Aave BNB
        crashPct = 30;
        super.setUp();
    }
}

/// Flash arbitrage on Base: a whale knocks the Uniswap 0.05% WETH/USDC pool off price,
/// then the executor buys the cheap WETH there and sells it on the 0.3% pool.
contract BaseArbFork is Test {
    address constant PROVIDER = 0xe20fCBdBfFC4Dd138cE8b2E6FBb6CB49777ad64D;
    address constant ROUTER = 0x2626664c2603336E57B271c5C0b26F421741e481;
    address constant WETH = 0x4200000000000000000000000000000000000006;
    address constant USDC = 0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913;

    DreamflashExecutor exec;
    address firer = makeAddr("anyImportedWallet");

    function setUp() public {
        vm.createSelectFork(vm.envOr("BASE_RPC", string("https://base-rpc.publicnode.com")));
        exec = new DreamflashExecutor(IPoolAddressesProvider(PROVIDER));
    }

    /// Knocks the 0.05% pool off price. The deepest dump the pool accepts at the live block is used
    /// (liquidity moves block to block, so a fixed size can run the pool dry and revert).
    function _whaleDump(uint256 wethAmt) internal {
        address whale = makeAddr("whale");
        uint256[4] memory sizes = [wethAmt, wethAmt / 2, wethAmt / 5, wethAmt / 12];
        for (uint256 i = 0; i < sizes.length; i++) {
            deal(WETH, whale, sizes[i]);
            vm.startPrank(whale);
            IERC20(WETH).approve(ROUTER, type(uint256).max);
            try ISwapRouter02(ROUTER).exactInputSingle(ISwapRouter02.ExactInputSingleParams(WETH, USDC, 500, whale, sizes[i], 0, 0)) {
                vm.stopPrank();
                console2.log("whale dump (WETH wei)", sizes[i]);
                return;
            } catch {
                vm.stopPrank();
            }
        }
        revert("pool refused every dump size");
    }

    function test_noEdgeReverts() public {
        vm.prank(firer);
        vm.expectRevert();
        exec.arb(USDC, 10_000e6, WETH, ROUTER, 500, ROUTER, 3000, 1e6);
    }

    function test_arbPaysTheCaller() public {
        _whaleDump(3_000 ether);
        vm.prank(firer);
        uint256 profit = exec.arb(USDC, 20_000e6, WETH, ROUTER, 500, ROUTER, 3000, 1e6);
        assertGt(profit, 1e6);
        assertEq(IERC20(USDC).balanceOf(firer), profit, "profit goes to whoever fired");
        assertEq(IERC20(USDC).balanceOf(address(exec)), 0, "contract keeps nothing");
        assertEq(IERC20(WETH).balanceOf(address(exec)), 0, "no mid token left behind");
        console2.log("arb profit (USDC 6dp)", profit);
    }

    function _hops2() internal pure returns (DreamflashExecutor.Hop[] memory h) {
        h = new DreamflashExecutor.Hop[](2);
        h[0] = DreamflashExecutor.Hop(ROUTER, WETH, 500);
        h[1] = DreamflashExecutor.Hop(ROUTER, USDC, 3000);
    }

    function test_multiNoEdgeReverts() public {
        vm.prank(firer);
        vm.expectRevert();
        exec.arbMulti(USDC, 10_000e6, _hops2(), 1e6);
    }

    function test_multiRejectsRouteNotEndingInLoanAsset() public {
        DreamflashExecutor.Hop[] memory h = new DreamflashExecutor.Hop[](1);
        h[0] = DreamflashExecutor.Hop(ROUTER, WETH, 500);
        vm.prank(firer);
        vm.expectRevert(DreamflashExecutor.BadRoute.selector);
        exec.arbMulti(USDC, 10_000e6, h, 0);
    }

    function test_multiPaysTheCaller() public {
        _whaleDump(3_000 ether);
        vm.prank(firer);
        uint256 profit = exec.arbMulti(USDC, 20_000e6, _hops2(), 1e6);
        assertGt(profit, 1e6);
        assertEq(IERC20(USDC).balanceOf(firer), profit, "profit goes to whoever fired");
        assertEq(IERC20(WETH).balanceOf(address(exec)), 0, "no mid token left behind");
        console2.log("multi-hop profit (USDC 6dp)", profit);
    }
}
