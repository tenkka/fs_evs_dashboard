"use client";

import { useParams } from "next/navigation";
import { ChatView } from "@/components/assistant/ChatView";

export default function AssistantChatPage() {
  const { chatId } = useParams<{ chatId: string }>();
  // The key guarantees one chat's draft text and attachment chips never carry over to another.
  return <ChatView key={chatId} chatId={chatId} />;
}
