// Family plan (Grátis / Premium): what the family has today and how much of each limit it uses.
// The limit checks themselves run in the services that create things (card, recurrence, group join, invoice check).
import groupModel from '../models/group.model.js';
import cardModel from '../models/card.model.js';
import recurrenceModel from '../models/recurrence.model.js';
import invoiceCheckUsageModel from '../models/invoice-check-usage.model.js';
import { getEffectivePlan, getPlanLimits } from '../utils/plan.js';
import { startOfMonthInBrazil, todayInBrazil } from '../utils/date.js';
import { isBillingEnabled } from '../utils/billing-config.js';

// The plan that counts today and its limits. Read from the database on every call (an ended PAID plan is FREE at once).
const loadGroup = async (groupId: string) => {
    const group = await groupModel.getPlan(groupId);
    if (!group) throw new Error("Group not found!");

    return group;
}

const getForGroup = async (groupId: string) => {
    const plan = getEffectivePlan(await loadGroup(groupId));

    return { plan, limits: getPlanLimits(plan.tier) };
}

// GET /group/plan: plan, usage counted by the server, and limits (null = unlimited).
// billing: the subscription state for the "Plano" card (never the Asaas ids). enabled = Asaas settings present.
const getSummary = async (groupId: string) => {
    const group = await loadGroup(groupId);
    const plan = getEffectivePlan(group);
    const limits = getPlanLimits(plan.tier);
    const billing = { cycle: group.billingCycle, active: Boolean(group.asaasSubscriptionId), enabled: isBillingEnabled() };

    const [members, cards, recurrences, invoiceChecksThisMonth] = await Promise.all([
        groupModel.countUsersByGroup(groupId),
        cardModel.countByGroup(groupId),
        recurrenceModel.countActive(groupId, todayInBrazil()),
        invoiceCheckUsageModel.countSince(groupId, startOfMonthInBrazil())
    ]);

    return { plan, usage: { members, cards, recurrences, invoiceChecksThisMonth }, limits, billing };
}

export default { getForGroup, getSummary };
