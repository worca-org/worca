The PR review plugin brings six workflow files for .github/workflows and two starter rule files for .worca/pr-review.
The starters (gate.json and voice.json) are written only when the project does not have them; a file you edited is never touched.

Set these in the repository settings under Secrets and variables, Actions:
  PR_REVIEW_IMAGE (variable, required): the Worca image, pinned by digest.
  PR_REVIEW_PLUGIN_REF (variable, required): the full commit SHA of the plugin.
  PR_REVIEW_ANTHROPIC_API_KEY (secret, required): a model key with a spend limit.
Every other setting is optional and has a default.
Recommended: keep the two keys in a GitHub environment, as README.md says under "Keep the keys in an environment".

Pull requests from forks are reviewed by default, and only when a person with write access asks. Set the variable
PR_REVIEW_FORKS to false to turn that off.

Create the trigger label that starts a review: gh label create worca-review
GitHub never gets a label from the plugin.

A person with write access can also comment on a pull request. The whole comment must be the command:
  | Comment        | What it does                                                | Cost            |
  | worca review   | starts a full review; needs your own app                    | one full review |
  | worca conflict | fixes the merge conflicts; needs PR_REVIEW_FIX_CONFLICTS    | one fix         |
  | worca approve  | a core maintainer's approval, for the state label only      | nothing         |

Commit the workflow files to the default branch; the reply signal file
(pr-review-reply-signal.yml) must also be on every base branch you want answers on,
and where an approval sets the state label at once.
If your CI workflow is not named CI, put its name in pr-review-labels.yml.

To check the setup, run this with the GitHub CLI signed in:
  node ~/.worca-cc/plugins/pr-review/current/ci/setup-check.mjs --repo OWNER/NAME
(If you keep Worca's data elsewhere, replace ~/.worca-cc with that folder.)

Full steps and every setting: README.md in the plugin folder
(~/.worca-cc/plugins/pr-review/current/README.md).
