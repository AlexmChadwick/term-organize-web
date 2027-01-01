"use client";

import { RequestNotice } from "@/components/request-notice";

export default function Loading() {
  return <RequestNotice pending message="Loading this page..." label="Retry page" retry={() => window.location.reload()} />;
}
