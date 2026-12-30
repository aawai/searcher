export const unknownPriceNotice = "价格未提供，可能收费，金额以服务商账单为准";

export interface AiCostConfirmation {
    kind: "ai-cost-confirmation";
    token: string;
    requestKey: string;
    recipients: { provider: string; model: string; price?: string }[];
    scope: string;
    maximumCalls: number;
    images: number;
    eachTime: boolean;
}
