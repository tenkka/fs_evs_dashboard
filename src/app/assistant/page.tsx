import { ChatView } from "@/components/assistant/ChatView";

// A new chat. The chat doc is only created when the first message is sent.
export default function AssistantPage() {
  return <ChatView key="new" chatId={null} />;
}
