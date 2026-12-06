// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

/// Dreamflash lightning: one transaction that flash-borrows the debt asset from Aave V3,
/// liquidates an unhealthy position, swaps the seized collateral back on Uniswap V3,
/// repays the loan plus premium and sends what is left to the caller.
/// If the result is below the caller's minimum profit, everything reverts and only gas is lost.
///
/// Permissionless and ownerless: any wallet can fire it and profit always goes to the wallet
/// that fired it (msg.sender). The contract never holds funds between transactions.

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
    ISwapRouter02 public immutable router;

    struct Job {
        address caller;
        address collateral;
        address debt;
        address user;
        uint24 swapFee;
        uint256 minProfit;
    }

    error NotPool();
    error NotSelf();
    error NoCaller();
    error Unprofitable(uint256 got, uint256 needed);
    error TransferFailed();

    event Fired(address indexed caller, address indexed user, address collateral, address debt, uint256 debtCovered, uint256 profit);

    // Set for the duration of one fire() so executeOperation knows who fired.
    address private transient_caller;
    bool private locked;

    constructor(IPoolAddressesProvider provider_, ISwapRouter02 router_) {
        provider = provider_;
        router = router_;
    }

    /// Fire a liquidation. `debtToCover` is the exact debt amount (debt-asset units) to repay,
    /// as computed by the app (at most the close factor Aave allows).
    function fire(
        address collateral,
        address debt,
        address user,
        uint256 debtToCover,
        uint24 swapFee,
        uint256 minProfit
    ) external returns (uint256 profit) {
        require(!locked, "reentry");
        locked = true;
        transient_caller = msg.sender;
        Job memory job = Job(msg.sender, collateral, debt, user, swapFee, minProfit);
        IPool pool = IPool(provider.getPool());
        uint256 before = IERC20(debt).balanceOf(address(this));
        pool.flashLoanSimple(address(this), debt, debtToCover, abi.encode(job), 0);
        uint256 afterBal = IERC20(debt).balanceOf(address(this));
        profit = afterBal - before;
        if (profit < minProfit) revert Unprofitable(profit, minProfit);
        _send(debt, msg.sender, profit);
        emit Fired(msg.sender, user, collateral, debt, debtToCover, profit);
        transient_caller = address(0);
        locked = false;
    }

    /// Aave V3 flash-loan callback.
    function executeOperation(address asset, uint256 amount, uint256 premium, address initiator, bytes calldata params)
        external
        returns (bool)
    {
        address pool = provider.getPool();
        if (msg.sender != pool) revert NotPool();
        if (initiator != address(this)) revert NotSelf();
        Job memory job = abi.decode(params, (Job));
        if (job.caller == address(0) || job.caller != transient_caller) revert NoCaller();

        _approve(asset, pool, amount);
        IPool(pool).liquidationCall(job.collateral, asset, job.user, amount, false);

        uint256 seized = IERC20(job.collateral).balanceOf(address(this));
        if (seized > 0 && job.collateral != asset) {
            _approve(job.collateral, address(router), seized);
            router.exactInputSingle(
                ISwapRouter02.ExactInputSingleParams({
                    tokenIn: job.collateral,
                    tokenOut: asset,
                    fee: job.swapFee,
                    recipient: address(this),
                    amountIn: seized,
                    amountOutMinimum: 0, // the profit check in fire() is the slippage guard
                    sqrtPriceLimitX96: 0
                })
            );
        }
        uint256 owed = amount + premium;
        uint256 bal = IERC20(asset).balanceOf(address(this));
        if (bal < owed) revert Unprofitable(0, job.minProfit);
        _approve(asset, pool, owed);
        return true;
    }

    function _approve(address token, address spender, uint256 amt) private {
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.approve.selector, spender, amt));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }

    function _send(address token, address to, uint256 amt) private {
        if (amt == 0) return;
        (bool ok, bytes memory data) = token.call(abi.encodeWithSelector(IERC20.transfer.selector, to, amt));
        if (!ok || (data.length != 0 && !abi.decode(data, (bool)))) revert TransferFailed();
    }
}
