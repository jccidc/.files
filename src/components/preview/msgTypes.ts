export interface MessagePreview {
  subject: string;
  from: string;
  to: string[];
  cc: string[];
  bcc: string[];
  date: string;
  body: string;
  html: boolean;
  attachments: string[];
  notices: string[];
}
