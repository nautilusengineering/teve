export async function askQuestionBody(input, ctx) {
    const answer = await ctx.ask(toAskQuestionRequest(input));
    return toAskQuestionOutput(answer);
}
export function toAskQuestionRequest(input) {
    const options = input.options?.map((option) => ({
        description: option.description,
        id: option.label,
        label: option.label,
    }));
    return {
        allowFreeform: true,
        display: options === undefined ? "text" : "select",
        prompt: input.question,
        ...(options !== undefined && { options }),
    };
}
export function toAskQuestionOutput(answer) {
    switch (answer.status) {
        case "answered":
            return { answer: answer.optionId ?? answer.text ?? "", status: "answered" };
        case "cancelled":
            return { interrupted: true };
        case "unavailable":
            return { status: "unavailable" };
    }
}
