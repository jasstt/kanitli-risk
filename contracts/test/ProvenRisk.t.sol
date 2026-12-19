// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console} from "forge-std/Test.sol";
import {ProvenRisk} from "../src/ProvenRisk.sol";
import {DemoConfig} from "../script/DemoConfig.sol";

/// Hand-written property tests. Exact-value checks against the off-chain engine live in the
/// generated Fixtures.t.sol.
contract ProvenRiskTest is Test {
    ProvenRisk internal pr;
    address internal alice = makeAddr("alice");

    uint16[6] internal ZERO;

    function setUp() public {
        vm.roll(100);
        pr = new ProvenRisk{value: 1 ether}(DemoConfig.get());
    }

    function t2(uint16 a, uint16 b) internal pure returns (uint16[2] memory r) {
        r[0] = a;
        r[1] = b;
    }

    function noExtra() internal pure returns (uint16[6][] memory) {
        return new uint16[6][](0);
    }

    function fallbackTheta() internal view returns (uint16[2] memory) {
        return t2(pr.fallbackTheta0(), pr.fallbackTheta1());
    }

    // ------------------------------------------------------------ config and views

    function test_StartsAtFallback() public view {
        uint16[2] memory a = pr.getActiveTheta();
        assertEq(a[0], pr.fallbackTheta0());
        assertEq(a[1], pr.fallbackTheta1());
    }

    function test_FallbackSurvivesFrontLoadedShapes() public view {
        for (uint256 j = 0; j < 2; j++) {
            (uint256 bd,,) = pr.simulate(fallbackTheta(), pr.examScenario(bytes32(0), j));
            assertLe(bd, pr.reserve(), "fallback must survive the worst corner shapes");
        }
    }

    function test_InBoundsRules() public view {
        uint16[6] memory s;
        assertTrue(pr.inBounds(s));
        s[0] = 2_001; // one step too big
        assertFalse(pr.inBounds(s));
        s[0] = 2_000;
        s[1] = 1_501; // asset 0 total 3501 > 3500
        assertFalse(pr.inBounds(s));
        s[1] = 1_500;
        s[3] = 1_501; // joint 5001 > 5000
        assertFalse(pr.inBounds(s));
        s[3] = 1_500;
        assertTrue(pr.inBounds(s));
    }

    function testFuzz_ExamScenariosStayInBounds(bytes32 seed_, uint8 j) public view {
        assertTrue(pr.inBounds(pr.examScenario(seed_, j)));
    }

    function test_NoShockNoLoss() public view {
        (uint256 bd, uint256 liq,) = pr.simulate(t2(8_900, 8_900), ZERO);
        assertEq(bd, 0);
        assertEq(liq, 0);
    }

    function test_CapacityGrowsWithTheta() public view {
        assertLt(pr.capacity(t2(3_000, 3_000)), pr.capacity(t2(6_000, 6_000)));
        assertLt(pr.capacity(t2(6_000, 3_000)), pr.capacity(t2(6_000, 6_000)));
    }

    function test_LossGrowsWithTheta() public view {
        uint16[6] memory s = pr.examScenario(bytes32(0), 1);
        (uint256 bdLow, uint256 liqLow,) = pr.simulate(t2(4_000, 4_000), s);
        (uint256 bdHigh, uint256 liqHigh,) = pr.simulate(t2(8_000, 8_000), s);
        console.log("theta 40%: bad debt", bdLow / 1e18, "liquidations", liqLow);
        console.log("theta 80%: bad debt", bdHigh / 1e18, "liquidations", liqHigh);
        assertGt(liqHigh, 0);
        assertGe(bdHigh, bdLow);
    }

    // ------------------------------------------------------------ exam

    function test_RiskyProposalFailsAndKeepsOldSetting() public {
        (bool passed, uint256 worst,) = pr.propose(t2(8_900, 8_900), noExtra());
        assertFalse(passed);
        assertGt(worst, pr.reserve());
        uint16[2] memory a = pr.getActiveTheta();
        assertEq(a[0], pr.fallbackTheta0(), "old setting stays");
    }

    function test_ExtraScenarioJoinsTheExam() public {
        // the adversary's scenario from the demo, supplied as an extra exam question
        uint16[6][] memory extra = new uint16[6][](1);
        extra[0] = [uint16(0), 0, 0, 0, 1_500, 2_000];
        (bool passed, uint256 worst, uint256 idx) = pr.propose(t2(5_200, 8_100), extra);
        assertFalse(passed);
        assertGt(worst, pr.reserve());
        assertEq(idx, pr.examSize(), "the extra scenario is the worst one");
    }

    function test_ExtraScenarioMustBeInBounds() public {
        uint16[6][] memory extra = new uint16[6][](1);
        extra[0][0] = 9_999;
        vm.expectRevert(ProvenRisk.OutOfBounds.selector);
        pr.propose(t2(3_000, 3_000), extra);
    }

    function test_ThetaAboveLimitReverts() public {
        vm.expectRevert(abi.encodeWithSelector(ProvenRisk.ThetaTooHigh.selector, 0, 9_000));
        pr.propose(t2(9_000, 3_000), noExtra());
    }

    function test_Gas() public {
        uint256 g = gasleft();
        pr.propose(t2(5_200, 7_800), noExtra());
        console.log("propose gas (80 borrowers, 16 scenarios):", g - gasleft());
        g = gasleft();
        pr.challenge(ZERO);
        console.log("challenge gas (1 scenario):", g - gasleft());
    }

    // ------------------------------------------------------------ challenge

    function test_ChallengeAtFallbackClosesTheMarket() public {
        // a fragile fallback: a successful challenge while it is live drops the setting to zero
        ProvenRisk.Config memory c = DemoConfig.get();
        c.fallbackTheta0 = 8_900;
        c.fallbackTheta1 = 8_900;
        ProvenRisk weak = new ProvenRisk{value: 1 ether}(c);
        uint16[6] memory s = weak.examScenario(bytes32(0), 0);
        vm.prank(alice);
        (bool success,) = weak.challenge(s);
        assertTrue(success);
        uint16[2] memory a = weak.getActiveTheta();
        assertEq(a[0], 0, "fallback was live, so the market closes");
        assertEq(a[1], 0);
        assertEq(alice.balance, c.bounty);
    }

    function test_FailedChallengeChangesNothing() public {
        vm.prank(alice);
        (bool success,) = pr.challenge(ZERO);
        assertFalse(success);
        uint16[2] memory a = pr.getActiveTheta();
        assertEq(a[0], pr.fallbackTheta0());
        assertEq(alice.balance, 0);
    }

    function test_ChallengeOutOfBoundsReverts() public {
        uint16[6] memory s;
        s[0] = 2_001;
        vm.expectRevert(ProvenRisk.OutOfBounds.selector);
        pr.challenge(s);
    }

    function test_NoBountyWhenUnfunded() public {
        ProvenRisk.Config memory c = DemoConfig.get();
        c.fallbackTheta0 = 8_900;
        c.fallbackTheta1 = 8_900;
        ProvenRisk unfunded = new ProvenRisk(c);
        vm.prank(alice);
        (bool success,) = unfunded.challenge(unfunded.examScenario(bytes32(0), 0));
        assertTrue(success);
        assertEq(alice.balance, 0);
    }
}
