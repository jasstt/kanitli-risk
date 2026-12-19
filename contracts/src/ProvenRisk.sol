// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title ProvenRisk
/// @notice A lending risk setting ("how much may be borrowed against collateral") only goes live
/// after it passes an on-chain exam: the contract replays a set of bad-market scenarios, including
/// liquidation cascades, against every borrower and checks that losses stay within the reserve.
/// Anyone may later challenge the live setting with a scenario inside the declared bounds; a
/// successful challenge revokes the setting and pays a bounty.
/// @dev The simulation is deterministic integer arithmetic and is mirrored bit-for-bit by the
/// off-chain engine (web/src/engine/model.ts). Keep both in sync.
contract ProvenRisk {
    // ---------------------------------------------------------------- constants
    uint256 internal constant WAD = 1e18;
    uint256 internal constant BPS = 10_000;
    uint256 public constant K = 2; // collateral assets
    uint256 public constant T = 3; // shock steps per scenario
    uint256 public constant S = K * T; // shock values per scenario, index k * T + t

    // ---------------------------------------------------------------- immutable config
    uint256 public immutable seed; // borrowers are derived from this seed
    uint256 public immutable nPositions;
    uint256 public immutable bufferBps; // liquidation threshold = theta + buffer
    uint256 public immutable poolX0; // collateral reserve of asset 0's pool (wad)
    uint256 public immutable poolY0; // stable reserve of asset 0's pool (wad)
    uint256 public immutable poolX1;
    uint256 public immutable poolY1;
    // Declared bounds of a "bad day" (fixed at deploy, cannot change):
    uint256 public immutable maxStepBps; // max drop of one asset in one step
    uint256 public immutable maxTotalBps; // max sum of one asset's step drops
    uint256 public immutable jointBudgetBps; // max sum of all drops of all assets
    uint256 public immutable reserve; // tolerated bad debt (stable, wad)
    uint256 public immutable examSize; // scenarios drawn by the chain per proposal
    uint256 public immutable bounty; // paid (wei) for a successful challenge
    uint16 public immutable fallbackTheta0;
    uint16 public immutable fallbackTheta1;

    // ---------------------------------------------------------------- state
    uint16[2] public activeTheta; // live max borrow ratio per asset (bps)
    uint256 public proposalCount;
    uint256 public challengeCount;

    // ---------------------------------------------------------------- events
    event Proposed(
        uint256 indexed id,
        address indexed proposer,
        uint16[2] theta,
        bool passed,
        uint256 worstBadDebt,
        uint256 worstIndex,
        uint256 scenariosChecked,
        uint256 capacity,
        bytes32 examSeed
    );
    event Challenged(
        uint256 indexed id,
        address indexed challenger,
        uint16[6] shocks,
        uint256 badDebt,
        bool success,
        uint16[2] thetaBefore,
        uint16[2] thetaAfter,
        uint256 paid
    );

    // ---------------------------------------------------------------- errors
    error BadConfig();
    error ThetaTooHigh(uint256 k, uint256 theta);
    error OutOfBounds();

    struct Config {
        uint256 seed;
        uint256 nPositions;
        uint256 bufferBps;
        uint256 poolX0;
        uint256 poolY0;
        uint256 poolX1;
        uint256 poolY1;
        uint256 maxStepBps;
        uint256 maxTotalBps;
        uint256 jointBudgetBps;
        uint256 reserve;
        uint256 examSize;
        uint256 bounty;
        uint16 fallbackTheta0;
        uint16 fallbackTheta1;
    }

    struct Book {
        uint8[] asset;
        uint256[] value; // collateral value at the start price (stable, wad)
        uint256[] coll; // collateral amount (wad)
        uint256[] util; // share of the allowed debt actually borrowed (bps)
    }

    constructor(Config memory c) payable {
        if (
            c.nPositions == 0 || c.poolX0 == 0 || c.poolY0 == 0 || c.poolX1 == 0 || c.poolY1 == 0
                || c.maxStepBps >= BPS || c.bufferBps >= BPS || c.examSize == 0
        ) revert BadConfig();
        seed = c.seed;
        nPositions = c.nPositions;
        bufferBps = c.bufferBps;
        poolX0 = c.poolX0;
        poolY0 = c.poolY0;
        poolX1 = c.poolX1;
        poolY1 = c.poolY1;
        maxStepBps = c.maxStepBps;
        maxTotalBps = c.maxTotalBps;
        jointBudgetBps = c.jointBudgetBps;
        reserve = c.reserve;
        examSize = c.examSize;
        bounty = c.bounty;
        fallbackTheta0 = c.fallbackTheta0;
        fallbackTheta1 = c.fallbackTheta1;
        _checkTheta([c.fallbackTheta0, c.fallbackTheta1]);
        activeTheta = [c.fallbackTheta0, c.fallbackTheta1];
    }

    receive() external payable {}

    // ================================================================ exam and challenge

    /// @notice Propose a new setting. The chain draws `examSize` scenarios from the previous block
    /// hash (the proposer cannot pick them), adds any extra in-bounds scenarios supplied, and
    /// activates the setting only if no scenario's bad debt exceeds the reserve.
    function propose(uint16[2] calldata theta, uint16[6][] calldata extra)
        external
        returns (bool passed, uint256 worst, uint256 worstIndex)
    {
        _checkTheta(theta);
        bytes32 examSeed = blockhash(block.number - 1);
        Book memory book = _book();
        uint256 total = examSize + extra.length;
        for (uint256 j = 0; j < total; j++) {
            uint16[6] memory s;
            if (j < examSize) {
                s = examScenario(examSeed, j);
            } else {
                s = extra[j - examSize];
                if (!inBounds(s)) revert OutOfBounds();
            }
            (uint256 bd,,) = _simulate(book, theta, s);
            if (bd > worst || j == 0) {
                worst = bd;
                worstIndex = j;
            }
        }
        passed = worst <= reserve;
        uint256 id = ++proposalCount;
        if (passed) activeTheta = theta;
        emit Proposed(id, msg.sender, theta, passed, worst, worstIndex, total, _capacity(book, theta), examSeed);
    }

    /// @notice Challenge the live setting with an in-bounds scenario. If it pushes bad debt above
    /// the reserve, the setting falls back (first to the fallback, then to zero) and a bounty is paid.
    function challenge(uint16[6] calldata shocks) external returns (bool success, uint256 bd) {
        if (!inBounds(shocks)) revert OutOfBounds();
        uint16[2] memory before = activeTheta;
        (bd,,) = _simulate(_book(), before, shocks);
        success = bd > reserve;
        uint16[2] memory afterTheta = before;
        uint256 paid;
        if (success) {
            bool atFallback = before[0] == fallbackTheta0 && before[1] == fallbackTheta1;
            afterTheta = atFallback ? [uint16(0), uint16(0)] : [fallbackTheta0, fallbackTheta1];
            activeTheta = afterTheta;
            if (address(this).balance >= bounty && bounty > 0) {
                paid = bounty;
                // call, not transfer: on Monad a 2300-gas stipend can fail (docs: cold access cost)
                (bool ok,) = payable(msg.sender).call{value: paid}("");
                if (!ok) paid = 0;
            }
        }
        emit Challenged(++challengeCount, msg.sender, shocks, bd, success, before, afterTheta, paid);
    }

    // ================================================================ views

    /// @notice Bad debt, liquidation count and final pool prices for a setting and a scenario.
    function simulate(uint16[2] calldata theta, uint16[6] calldata shocks)
        external
        view
        returns (uint256 badDebt, uint256 liquidations, uint256[2] memory finalPrice)
    {
        _checkTheta(theta);
        return _simulate(_book(), theta, shocks);
    }

    /// @notice Total debt that borrowers take under a setting (what the protocol can lend).
    function capacity(uint16[2] calldata theta) external view returns (uint256) {
        return _capacity(_book(), theta);
    }

    function getActiveTheta() external view returns (uint16[2] memory) {
        return activeTheta;
    }

    /// @notice True if a scenario lies inside the declared bad-day bounds.
    function inBounds(uint16[6] memory s) public view returns (bool) {
        uint256 joint;
        for (uint256 k = 0; k < K; k++) {
            uint256 tot;
            for (uint256 t = 0; t < T; t++) {
                uint256 v = s[k * T + t];
                if (v > maxStepBps) return false;
                tot += v;
            }
            if (tot > maxTotalBps) return false;
            joint += tot;
        }
        return joint <= jointBudgetBps;
    }

    /// @notice Scenario j of an exam. j = 0 and 1 are front-loaded worst-case shapes, the rest are
    /// pseudo-random, scaled down to stay inside the bounds.
    function examScenario(bytes32 examSeed, uint256 j) public view returns (uint16[6] memory s) {
        uint256[6] memory v;
        if (j < 2) {
            // front-load each asset; j selects which asset gets the joint budget first
            uint256 jointLeft = jointBudgetBps;
            for (uint256 n = 0; n < K; n++) {
                uint256 k = j == 0 ? n : K - 1 - n;
                uint256 left = maxTotalBps < jointLeft ? maxTotalBps : jointLeft;
                jointLeft -= left;
                for (uint256 t = 0; t < T; t++) {
                    uint256 x = left < maxStepBps ? left : maxStepBps;
                    v[k * T + t] = x;
                    left -= x;
                }
            }
        } else {
            uint256 r = uint256(keccak256(abi.encode(examSeed, j)));
            for (uint256 i = 0; i < S; i++) {
                v[i] = ((r >> (16 * i)) & 0xffff) % (maxStepBps + 1);
            }
            uint256 joint;
            for (uint256 k = 0; k < K; k++) {
                uint256 tot;
                for (uint256 t = 0; t < T; t++) tot += v[k * T + t];
                if (tot > maxTotalBps) {
                    for (uint256 t = 0; t < T; t++) v[k * T + t] = v[k * T + t] * maxTotalBps / tot;
                }
                for (uint256 t = 0; t < T; t++) joint += v[k * T + t];
            }
            if (joint > jointBudgetBps) {
                for (uint256 i = 0; i < S; i++) v[i] = v[i] * jointBudgetBps / joint;
            }
        }
        for (uint256 i = 0; i < S; i++) s[i] = uint16(v[i]);
    }

    /// @notice Borrower i (derived from the seed): asset, start value, collateral, utilisation.
    function position(uint256 i) public view returns (uint8 asset, uint256 value, uint256 coll, uint256 util) {
        uint256 h = uint256(keccak256(abi.encode(seed, i)));
        asset = uint8(h % K);
        value = (1_000 + (h >> 8) % 99_000) * WAD;
        uint256 p0 = asset == 0 ? poolY0 * WAD / poolX0 : poolY1 * WAD / poolX1;
        coll = value * WAD / p0;
        util = 5_000 + (h >> 40) % 5_001;
    }

    // ================================================================ internals

    function _checkTheta(uint16[2] memory theta) internal view {
        for (uint256 k = 0; k < K; k++) {
            if (uint256(theta[k]) + bufferBps >= BPS) revert ThetaTooHigh(k, theta[k]);
        }
    }

    function _book() internal view returns (Book memory b) {
        uint256 n = nPositions;
        b.asset = new uint8[](n);
        b.value = new uint256[](n);
        b.coll = new uint256[](n);
        b.util = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            (b.asset[i], b.value[i], b.coll[i], b.util[i]) = position(i);
        }
    }

    function _debt(Book memory b, uint16[2] memory theta, uint256 i) internal pure returns (uint256) {
        return b.value[i] * theta[b.asset[i]] * b.util[i] / (BPS * BPS);
    }

    function _capacity(Book memory b, uint16[2] memory theta) internal pure returns (uint256 total) {
        for (uint256 i = 0; i < b.asset.length; i++) {
            total += _debt(b, theta, i);
        }
    }

    /// @dev Each step: every asset's pool price drops by its shock (reserves move along x*y=k), then
    /// unhealthy borrowers are liquidated in index order, selling their collateral into the pool.
    /// Sales push the price down further, so passes repeat until nobody new is liquidated (cascade).
    function _simulate(Book memory b, uint16[2] memory theta, uint16[6] memory shocks)
        internal
        view
        returns (uint256 bad, uint256 liquidations, uint256[2] memory finalPrice)
    {
        uint256 n = b.asset.length;
        uint256[2] memory x = [poolX0, poolX1];
        uint256[2] memory y = [poolY0, poolY1];
        uint256[2] memory lt = [uint256(theta[0]) + bufferBps, uint256(theta[1]) + bufferBps];
        uint256[] memory debt = new uint256[](n);
        bool[] memory gone = new bool[](n);
        for (uint256 i = 0; i < n; i++) {
            debt[i] = _debt(b, theta, i);
        }

        for (uint256 t = 0; t < T; t++) {
            for (uint256 k = 0; k < K; k++) {
                uint256 s = shocks[k * T + t];
                if (s == 0) continue;
                uint256 p = y[k] * WAD / x[k];
                uint256 pn = p * (BPS - s) / BPS;
                uint256 kk = x[k] * y[k];
                uint256 xn = _sqrt(kk * WAD / pn);
                x[k] = xn;
                y[k] = kk / xn;
            }
            bool changed = true;
            while (changed) {
                changed = false;
                for (uint256 i = 0; i < n; i++) {
                    if (gone[i]) continue;
                    uint256 k = b.asset[i];
                    uint256 p = y[k] * WAD / x[k];
                    if (debt[i] * BPS > (b.coll[i] * p / WAD) * lt[k]) {
                        uint256 out = y[k] * b.coll[i] / (x[k] + b.coll[i]);
                        x[k] += b.coll[i];
                        y[k] -= out;
                        if (out < debt[i]) bad += debt[i] - out;
                        gone[i] = true;
                        liquidations++;
                        changed = true;
                    }
                }
            }
        }
        finalPrice = [y[0] * WAD / x[0], y[1] * WAD / x[1]];
    }

    /// @dev floor(sqrt(a)), Babylonian method.
    function _sqrt(uint256 a) internal pure returns (uint256 z) {
        if (a == 0) return 0;
        z = a;
        uint256 x = a / 2 + 1;
        while (x < z) {
            z = x;
            x = (a / x + x) / 2;
        }
    }
}
