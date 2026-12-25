"""Multi-agent graph.

supervisor -> order_agent / policy_agent / action_agent -> supervisor -> ... -> writer -> reviewer
"""
import json
import operator
from typing import Annotated, Literal

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage, ToolMessage
from groq import BadRequestError
from langchain_groq import ChatGroq
from langgraph.errors import GraphRecursionError
from langgraph.graph import END, START, MessagesState, StateGraph
from langgraph.runtime import Runtime
from pydantic import BaseModel

from .config import MODEL, STORE_NAME
from .specialists import FALLBACK, build_specialist, stopped_early
from .tools import ACTION_TOOLS, ORDER_TOOLS, POLICY_TOOLS, Context

MAX_DRAFTS = 2
STRUCTURED_TRIES = 3
UNVERIFIED = "I couldn't verify an answer to that. Please contact our support team."

STORE = f"You work for {STORE_NAME}, an online store."

SPECIALISTS = {
    "order_agent": (
        f"""{STORE} You are the order specialist. Use the tools to gather the facts about the
customer's orders that answer the latest question. Return decisions come from
check_return_eligibility; report them as given. If you need an order ID and don't have one,
say so. Reply with short factual notes.""",
        ORDER_TOOLS,
    ),
    "policy_agent": (
        f"""{STORE} You are the policy specialist. Search the policies that apply to the latest
question. Reply with short factual notes and name the policy each fact comes from.
If no policy covers it, say so.""",
        POLICY_TOOLS,
    ),
    "action_agent": (
        f"""{STORE} You are the action specialist. Submit a refund request only when the
customer clearly asks for a refund or return and you know the order ID and reason. Otherwise
say what is missing. An admin approves or rejects requests; you cannot. Reply with short
factual notes.""",
        ACTION_TOOLS,
    ),
}

SUPERVISOR_PROMPT = f"""{STORE} You are the supervisor. Choose the next step for the customer's
latest message.
- order_agent: questions about the customer's own orders, including "can I return it?".
- policy_agent: needs store rules (returns, warranty, refunds, cancellation, shipping).
- action_agent: only when the customer asks you to go ahead with a refund or return
  ("refund order 1", "I want to send it back"). A question about whether it is possible is
  not such a request.
- answer: enough has been gathered, or no specialist is needed.
Use as few specialists as possible:
- A question about whether an order can be returned needs only order_agent.
- A refund request needs only action_agent, which checks eligibility itself.
Each specialist can be used once."""

WRITER_PROMPT = f"""{STORE} Write the reply to the customer's latest message.
State only facts found in the evidence. If it doesn't answer the question, say what you need
or what you don't know. An eligibility result already accounts for delivery status and dates:
state it as settled and do not add "if delivered" or similar conditions. You cannot approve refunds or cancel orders. A submitted refund
request is still waiting for admin approval.
If you cannot help, or they ask for a person, point them to the "Talk to a human" button.
Keep it short and friendly, in plain text."""

REVIEWER_PROMPT = f"""{STORE} You check a draft reply before the customer sees it.
Reject it if it states something the evidence doesn't support, contradicts a policy, or
claims or promises an action the evidence doesn't show. A submitted refund request is not
an approved refund. Asking for more information or saying
something is unknown is fine. When rejecting, give one sentence of feedback."""


class Route(BaseModel):
    next: Literal["order_agent", "policy_agent", "action_agent", "answer"]


class Verdict(BaseModel):
    approved: bool
    feedback: str


class State(MessagesState):
    next: str
    agents: Annotated[list, operator.add]
    evidence: Annotated[list, operator.add]
    tools_used: Annotated[list, operator.add]
    notes: Annotated[list, operator.add]
    actions: Annotated[list, operator.add]
    draft: str
    feedback: str
    drafts: int


def build_graph(model=None):
    if model is None:
        # Small max_tokens and low reasoning effort help stay inside Groq's rate limits.
        # max_retries waits and retries when Groq answers "too many requests".
        model = ChatGroq(
            model=MODEL, max_tokens=1500, reasoning_effort="low", timeout=45, max_retries=3
        )

    router = model.with_structured_output(Route, method="json_schema", strict=True, include_raw=True)
    checker = model.with_structured_output(Verdict, method="json_schema", strict=True, include_raw=True)

    def structured(llm, messages):
        # Groq sometimes fails to produce valid JSON and answers 400. Try again, then give up.
        for _ in range(STRUCTURED_TRIES):
            try:
                result = llm.invoke(messages)
            except BadRequestError as error:
                if "json_validate_failed" not in str(error):
                    raise
                continue
            return None if stopped_early(result["raw"]) else result["parsed"]
        return None

    def gathered(state):
        return "\n".join(state["evidence"] + state["notes"]) or "(nothing gathered)"

    def supervisor(state: State):
        # Once something has been done, reply. Looking again would see our own new request
        # and report it as if it had existed before.
        if state["actions"]:
            return {"next": "writer"}
        prompt = f"{SUPERVISOR_PROMPT}\nAlready used: {state['agents'] or 'none'}"
        route = structured(router, [SystemMessage(prompt), *state["messages"]])
        choice = route.next if route else "answer"
        # Enforced in code, so the graph always terminates.
        if choice in state["agents"]:
            choice = "answer"
        return {"next": "writer" if choice == "answer" else choice}

    def specialist_node(name):
        prompt, tools = SPECIALISTS[name]
        subgraph = build_specialist(model, prompt, tools)

        def run(state: State, runtime: Runtime[Context]):
            try:
                result = subgraph.invoke(
                    {"messages": state["messages"]},
                    context=runtime.context,
                    config={"recursion_limit": 8},
                )
            except GraphRecursionError:
                return {"agents": [name], "notes": [f"{name} could not finish."]}
            new = result["messages"][len(state["messages"]):]
            done = [
                json.loads(m.content)
                for m in new
                if isinstance(m, ToolMessage) and m.name == "request_refund" and m.status != "error"
            ]
            return {
                "actions": [d["message"] for d in done if d["submitted"]],
                "agents": [name],
                "notes": [f"{name}: {new[-1].text}"],
                "evidence": [f"{m.name} returned {m.content}" for m in new if isinstance(m, ToolMessage)],
                "tools_used": [c["name"] for m in new if isinstance(m, AIMessage) for c in m.tool_calls],
            }

        return run

    def writer(state: State):
        prompt = f"{WRITER_PROMPT}\n\nEvidence:\n{gathered(state)}"
        if state.get("feedback"):
            prompt += f"\n\nYour previous draft was rejected: {state['feedback']}"
        reply = model.invoke([SystemMessage(prompt), *state["messages"]])
        text = "" if stopped_early(reply) else str(reply.text)
        return {"draft": text, "drafts": state.get("drafts", 0) + 1}

    def reviewer(state: State):
        check = (
            f"Customer message: {state['messages'][-1].text}\n\n"
            f"Evidence:\n{gathered(state)}\n\nDraft reply:\n{state['draft']}"
        )
        verdict = structured(checker, [SystemMessage(REVIEWER_PROMPT), HumanMessage(check)])
        # No verdict counts as a rejection: unchecked text is never sent.
        if verdict and verdict.approved and state["draft"]:
            return {"next": "end", "feedback": ""}
        if state["drafts"] < MAX_DRAFTS:
            feedback = verdict.feedback if verdict else "Stick strictly to the evidence."
            return {"next": "writer", "feedback": feedback}
        return {"next": "end", "draft": " ".join(state["actions"]) or UNVERIFIED}

    graph = StateGraph(State, context_schema=Context)
    graph.add_node("supervisor", supervisor)
    for name in SPECIALISTS:
        graph.add_node(name, specialist_node(name))
        graph.add_edge(name, "supervisor")
    graph.add_node("writer", writer)
    graph.add_node("reviewer", reviewer)

    graph.add_edge(START, "supervisor")
    graph.add_conditional_edges("supervisor", lambda s: s["next"], [*SPECIALISTS, "writer"])
    graph.add_edge("writer", "reviewer")
    graph.add_conditional_edges(
        "reviewer", lambda s: END if s["next"] == "end" else "writer", ["writer", END]
    )
    return graph.compile()


def answer(graph, message: str, user_id: int, history=()):
    messages = [
        HumanMessage(m["text"]) if m["role"] == "user" else AIMessage(m["text"]) for m in history
    ]
    messages.append(HumanMessage(message))
    try:
        result = graph.invoke(
            {"messages": messages, "agents": [], "evidence": [], "notes": [], "tools_used": [], "actions": []},
            context=Context(user_id=user_id),
        )
    except GraphRecursionError:
        return {"reply": FALLBACK, "agents": [], "tools_used": []}
    return {"reply": result["draft"], "agents": result["agents"], "tools_used": result["tools_used"]}
