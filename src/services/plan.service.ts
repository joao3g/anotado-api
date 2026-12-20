// Family plan (Grátis / Premium): what the family has today and how much of each limit it uses.
// The limit checks themselves run in the services that create things (card, recurrence, group join, invoice check).
import groupModel from '../models/group.model.js';
import cardModel from '../models/card.model.js';
import recurrenceModel from '../models/recurrence.model.js';
import invoiceCheckUsageModel from '../models/invoice-check-usage.model.js';
import { getEffectivePlan, getPlanLimits } from '../utils/plan.js';
import { startOfMonthInBrazil, todayInBrazil } from '../utils/date.js';

// The plan that counts today and its limits. Read from the database on every call (an ended PAID plan is FREE at once).
const getForGroup = async (groupId: string) => {
    const group = await groupModel.getPlan(groupId);
    if (!group) throw new Error("Group not found!");

    const plan = getEffectivePlan(group);

    return { plan, limits: getPlanLimits(plan.tier) };
}

// GET /group/plan: plan, usage counted by the server, and limits (null = unlimited).
const getSummary = async (groupId: string) => {
    const { plan, limits } = await getForGroup(groupId);

    const [members, cards, recurrences, invoiceChecksThisMonth] = await Promise.all([
        groupModel.countUsersByGroup(groupId),
        cardModel.countByGroup(groupId),
        recurrenceModel.countActive(groupId, todayInBrazil()),
        invoiceCheckUsageModel.countSince(groupId, startOfMonthInBrazil())
    ]);

    return { plan, usage: { members, cards, recurrences, invoiceChecksThisMonth }, limits };
}

export default { getForGroup, getSummary };
