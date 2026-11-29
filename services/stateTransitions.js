const FOUND_ITEM_TRANSITIONS = {
  pending_review: ['in_custody', 'at_reception', 'disposed', 'expired'],
  in_custody: ['at_reception', 'claimed', 'returned', 'expired', 'disposed'],
  at_reception: ['in_custody', 'claimed', 'returned', 'expired', 'disposed'],
  claimed: ['in_custody', 'at_reception', 'returned', 'expired'],
  returned: [],
  expired: ['disposed'],
  disposed: []
};

const CLAIM_TRANSITIONS = {
  pending_verification: ['pre_approved_by_challenge', 'approved', 'rejected', 'handed_over', 'cancelled', 'expired'],
  pre_approved_by_challenge: ['approved', 'rejected', 'handed_over', 'cancelled', 'expired'],
  approved: ['handed_over', 'rejected', 'cancelled', 'expired'],
  rejected: ['cancelled'],
  handed_over: ['handed_over'],
  cancelled: [],
  expired: []
};

const LOST_ITEM_TRANSITIONS = {
  active: ['resolved', 'cancelled', 'expired'],
  resolved: [],
  cancelled: [],
  expired: []
};

function assertTransition(current, next, allowed) {
  if (!Object.prototype.hasOwnProperty.call(allowed, current)) {
    throw new Error(`Unknown current status: ${current}`);
  }
  if (!allowed[current].includes(next)) {
    throw new Error(`Invalid status transition: ${current} -> ${next}`);
  }
  return true;
}

module.exports = {
  FOUND_ITEM_TRANSITIONS,
  CLAIM_TRANSITIONS,
  LOST_ITEM_TRANSITIONS,
  assertFoundItemTransition: (current, next) => assertTransition(current, next, FOUND_ITEM_TRANSITIONS),
  assertClaimTransition: (current, next) => assertTransition(current, next, CLAIM_TRANSITIONS),
  assertLostItemTransition: (current, next) => assertTransition(current, next, LOST_ITEM_TRANSITIONS)
};
