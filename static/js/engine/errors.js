// An error whose message is written for the person using the site.
// Anything else that is thrown is treated as a bug and reported generically.
export class UserError extends Error {
    constructor(message, code = "INVALID") {
        super(message);
        this.name = "UserError";
        this.code = code;
    }
}
