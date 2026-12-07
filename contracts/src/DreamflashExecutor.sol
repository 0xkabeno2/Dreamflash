// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Dreamflash lightning v2: one transaction that flash-borrows from Aave V3 and either
///  - liquidates an unhealthy position and swaps the seized collateral back (fire), or
///  - buys on one DEX and sells on another (arb),
/// then repays the loan plus premium and sends what is left to the caller.
/// If the result is below the caller's minimum profit, everything reverts and only gas is lost.
///
/// Permissionless and ownerless: any wallet can fire it and profit always goes to the wallet
/// that fired it (msg.sender). The contract never holds funds between transactions.
/// Routers are passed per call: any Uniswap-V3-style router whose exactInputSingle has no
/// deadline field (Uniswap SwapRouter02, PancakeSwap SmartRouter).

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

interface IPoolAddressesProvider {
    function getPool() external view returns (address);
}

interface IPool {
    function flashLoanSimple(address receiver, address asset, uint256 amount, bytes calldata params, uint16 referralCode) external;
    function liquidationCall(address collateral, address debt, address user, uint256 debtToCover, bool receiveAToken) external;
}

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }
    function exactInputSingle(ExactInputSingleParams calldata) external payable returns (uint256);
}

contract DreamflashExecutor {
    IPoolAddressesProvider public immutable provider;

    uint8 private constant KIND_LIQUIDATION = 1;
    uint8 private constant KIND_ARB = 2;
    uint8 private constant KIND_MULTI = 3;
    uint256 private constant MAX_HOPS = 4;

    /// One swap of a multi-hop route: tokenIn is the previous hop's tokenOut (the loan asset first).
    struct Hop {
        address router;
        address tokenOut;
        uint24 fee;
    }

    struct Job {
        uint8 kind;
        address caller;
        // liquidation: collateral / user; arb: mid token / unused
        address other;
        address user;
        address router1;
        uint24 fee1;
        address router2;
        uint24 fee2;
    }

    error NotPool();
    error NotSelf();
    error NoCaller();
    error Unprofitable(uint256 got, uint256 needed);
    error TransferFailed();
    error BadRoute();

    event Fired(address indexed caller, address indexed user, address collateral, address debt, uint256 debtCovered, uint256 profit);
    event Arbed(address indexed caller, address asset, address mid, uint256 amount, uint256 profit);
    event MultiArbed(address indexed caller, address asset, uint256 hops, uint256 amount, uint256 profit);

    // Set for the duration of one call so executeOperation knows who fired.
    address private transient_caller;
    bool private locked;

    constructor(IPoolAddressesProvider provider_) {
        provider = provider_;
    }

    modifier guarded() {
        require(!locked, "reentry");
        locked = true;
        transient_caller = msg.sender;
        _;
        transient_caller = address(0);
        locked = false;
    }

    /// Fire a liquidation. `debtToCover` is the exact debt amount (debt-asset units) to repay.
    /// Seized collateral is swapped back on `router` at pool fee `swapFee`.
    function fire(
        address collateral,
        address debt,
        address user,
        uint256 debtToCover,
        address router,
        uint24 swapFee,
        uint256 minProfit
    ) external guarded returns (uint256 profit) {
        Job memory job = Job(KIND_LIQUIDATION, msg.sender, collateral, user, router, swapFee, address(0), 0);
        profit = _flash(debt, debtToCover, abi.encode(job, new Hop[](0)), minProfit);
        emit Fired(msg.sender, user, collateral, debt, debtToCover, profit);
    }

    /// Flash-borrow `amount` of `asset`, swap it to `mid` on router1, swap back on router2.
    function arb(
        address asset,
        uint256 amount,
        address mid,
        address router1,
        uint24 fee1,
        address router2,
        uint24 fee2,
        uint256 minProfit
    ) external guarded returns (uint256 profit) {
        Job memory job = Job(KIND_ARB, msg.sender, mid, address(0), router1, fee1, router2, fee2);
        profit = _flash(asset, amount, abi.encode(job, new Hop[](0)), minProfit);
        emit Arbed(msg.sender, asset, mid, amount, profit);
    }

    /// Flash-borrow `amount` of `asset` and run 2 to 4 swaps that end back in `asset`
    /// (triangular and longer routes), each on its own router and pool fee.
    function arbMulti(address asset, uint256 amount, Hop[] calldata hops, uint256 minProfit) external guarded returns (uint256 profit) {
        if (hops.length < 2 || hops.length > MAX_HOPS || hops[hops.length - 1].tokenOut != asset) revert BadRoute();
        Job memory job = Job(KIND_MULTI, msg.sender, address(0), address(0), address(0), 0, address(0), 0);
        profit = _flash(asset, amount, abi.encode(job, hops), minProfit);
        emit MultiArbed(msg.sender, asset, hops.length, amount, profit);
    }

    function _flash(address asset, uint256 amount, bytes memory params, uint256 minProfit) private returns (uint256 profit) {
        uint256 before = IERC20(asset).balanceOf(address(this));
        IPool(provider.getPool()).flashLoanSimple(address(this), asset, amount, params, 0);
        uint256 afterBal = IERC20(asset).balanceOf(address(this));
        profit = afterBal - before;
        if (profit < minProfit) revert Unprofitable(profit, minProfit);
        _send(asset, msg.sender, profit);
    }

    /// Aave V3 flash-loan callback.
    function executeOperation(address asset, uint256 amount, uint256 premium, address initiator, bytes calldata params)
        external
        returns (bool)
    {
        address pool = provider.getPool();
        if (msg.sender != pool) revert NotPool();
        if (initiator != address(this)) revert NotSelf();
        (Job memory job, Hop[] memory hops) = abi.decode(params, (Job, Hop[]));
        if (job.caller == address(0) || job.caller != transient_caller) revert NoCaller();

        if (job.kind == KIND_LIQUIDATION) {
            _approve(asset, pool, amount);
            IPool(pool).liquidationCall(job.other, asset, job.user, amount, false);
            uint256 seized = IERC20(job.other).balanceOf(address(this));
            if (seized > 0 && job.other != asset) _swap(job.router1, job.other, asset, job.fee1, seized);
        } else if (job.kind == KIND_ARB) {
            uint256 got = _swap(job.router1, asset, job.other, job.fee1, amount);
            _swap(job.router2, job.other, asset, job.fee2, got);
        } else if (job.kind == KIND_MULTI) {
            address tokenIn = asset;
            uint256 amt = amount;
            for (uint256 i = 0; i < hops.length; i++) {
                amt = _swap(hops[i].router, tokenIn, hops[i].tokenOut, hops[i].fee, amt);
                tokenIn = hops[i].tokenOut;
            }
        } else {
            revert NoCaller();
        }

        uint256 owed = amount + premium;
        uint256 bal = IERC20(asset).balanceOf(address(this));
        if (bal < owed) revert Unprofitable(0, owed);
        _approve(asset, pool, owed);
        return true;
    }

    function _swap(address router, address tokenIn, address tokenOut, uint24 fee, uint256 amountIn) private returns (uint256) {
        _approve(tokenIn, router, amountIn);
        return
            ISwapRouter02(router).exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: tokenIn,
                    tokenOut: tokenOut,
                    fee: fee,
                    recipient: address(this),
                    amountIn: amountIn,
                    amountOutMinimum: 0, // the profit check is the slippage guard
                    sqrtPriceLimitX96: 0
                })
            );
    }

    function _approve(address token, address spender, uint256 amt) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amt));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) {
            // USDT-style tokens need the allowance cleared first.
            token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, 0));
            (ok, data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amt));
            if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
        }
    }

    function _send(address token, address to, uint256 amt) private {
        if (amt == 0) return;
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amt));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
