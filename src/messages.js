// Reply wording. Opt-in / HELP / opt-out text is verbatim from
// /workspace/headingover-legal/final/twilio-campaign-resubmission.md (10DLC campaign). Do not reword without Legal.
const NUMBER_E164 = process.env.HEADINGOVER_NUMBER || '+12272399416';
const NUMBER_PRETTY = (() => {
  const d = NUMBER_E164.replace(/\D/g, '').slice(-10);
  return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
})();

const OPT_IN =
  "HeadingOver Schedule Alerts: You're signed up for schedule texts. Msg frequency varies. Msg & data rates may apply. Reply HELP for help, STOP to opt out. Terms: headingover.com/sms-terms";
const HELP =
  'HeadingOver Schedule Alerts: schedule texts for your crew. Email hello@headingover.com for help. Msg & data rates may apply. Reply STOP to opt out.';
const OPT_OUT = "HeadingOver: You're unsubscribed and won't get more texts. Reply START to rejoin."; // sent by Twilio's opt-out handling, not by us

const forwardLine = (code) =>
  `Get our schedule by text: text JOIN ${code} to ${NUMBER_PRETTY}. Msg & data rates may apply. Reply STOP anytime.`;
const forwardLink = (code) => `sms:${NUMBER_E164}?&body=JOIN%20${code}`;

const BAD_CODE =
  "HeadingOver: That crew code didn't match. Ask your manager for the 4-digit code, then text JOIN and the code. Reply HELP for help.";
const TRY_AGAIN = 'HeadingOver: Something went wrong on our end. Please try again in a minute.';
const NOT_SET_UP = "HeadingOver: This number isn't set up yet.";
const NEED_START = 'HeadingOver: Text START to turn on schedule texts, then send your job again.';

module.exports = {
  NUMBER_E164, NUMBER_PRETTY, OPT_IN, HELP, OPT_OUT, forwardLine, forwardLink,
  BAD_CODE, TRY_AGAIN, NOT_SET_UP, NEED_START,
};
