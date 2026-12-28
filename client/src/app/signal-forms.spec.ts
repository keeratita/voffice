import { Component, signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { FormField, form, minLength, pattern, required, submit } from "@angular/forms/signals";
import { afterEach, describe, expect, it } from "vitest";

@Component({
  selector: "app-login-form-host",
  imports: [FormField],
  template: `
    <form (submit)="onSubmit(); $event.preventDefault()">
      <input id="username" [formField]="loginForm.username" aria-describedby="usernameErr" />
      @if (loginForm.username().touched() && loginForm.username().errors().length) {
        <p id="usernameErr">{{ loginForm.username().errors()[0].message }}</p>
      }
      <button id="submit" type="submit">Go</button>
    </form>
  `,
})
class LoginFormHost {
  readonly model = signal({ username: "" });
  readonly loginForm = form(this.model, (s) => {
    required(s.username, { message: "Username is required" });
    minLength(s.username, 3, { message: "3-15 chars: letters, digits, . _ -" });
    pattern(s.username, /^[A-Za-z0-9._-]+$/, {
      message: "3-15 chars: letters, digits, . _ -",
    });
  });
  submitted = 0;

  onSubmit(): void {
    submit(this.loginForm, async () => {
      this.submitted += 1;
    });
  }
}

describe("Signal Forms spike", () => {
  afterEach(() => TestBed.resetTestingModule());

  it("tracks valid/invalid state, submits only valid values, and marks touched", async () => {
    await TestBed.configureTestingModule({ imports: [LoginFormHost] }).compileComponents();
    const fixture = TestBed.createComponent(LoginFormHost);
    const host = fixture.componentInstance;
    await fixture.whenStable();
    expect(host.loginForm.username().valid()).toBe(false);
    expect(host.loginForm.username().touched()).toBe(false);
    expect(host.loginForm.username().errors()[0]?.message).toBe("Username is required");

    host.model.set({ username: "maya" });
    await fixture.whenStable();
    expect(host.loginForm.username().valid()).toBe(true);

    await host.onSubmit();
    expect(host.submitted).toBe(1);

    host.model.set({ username: "!" });
    await fixture.whenStable();
    expect(host.loginForm.username().valid()).toBe(false);
    await host.onSubmit();
    expect(host.submitted).toBe(1);
    expect(host.loginForm.username().touched()).toBe(true);
  });

  it("marks the field touched on blur and renders the error text", async () => {
    await TestBed.configureTestingModule({ imports: [LoginFormHost] }).compileComponents();
    const fixture = TestBed.createComponent(LoginFormHost);
    await fixture.whenStable();
    const input = fixture.nativeElement.querySelector("#username") as HTMLInputElement;
    input.dispatchEvent(new Event("blur"));
    await fixture.whenStable();
    expect(fixture.componentInstance.loginForm.username().touched()).toBe(true);
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector("#usernameErr")?.textContent).toContain(
      "Username is required"
    );
  });
});
