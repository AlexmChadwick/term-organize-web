import { describe, expect, it } from "vitest";
import { professorRateMyProfessorsURL, RATE_MY_PROFESSORS_NOTE } from "./professor-rmp";

describe("professor Rate My Professors link", () => {
  it("searches Northeastern school 696 with the display name", () => {
    expect(professorRateMyProfessorsURL("Jane Doe")).toBe(
      "https://www.ratemyprofessors.com/search/professors/696?q=Jane%20Doe",
    );
  });

  it("turns a Banner last, first name into the display name before encoding", () => {
    expect(professorRateMyProfessorsURL("Doe, Jane")).toBe(
      "https://www.ratemyprofessors.com/search/professors/696?q=Jane%20Doe",
    );
  });

  it("percent-encodes a name the same way as the Swift professor page", () => {
    expect(professorRateMyProfessorsURL("José O'Neil-Smith")).toContain("q=Jos%C3%A9%20O%27Neil-Smith");
  });

  it("says the ratings are not from Northeastern or this app", () => {
    expect(RATE_MY_PROFESSORS_NOTE).toContain("aren't affiliated with Northeastern or this app");
  });
});
