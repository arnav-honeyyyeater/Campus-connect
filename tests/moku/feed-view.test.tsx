import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FeedView, PostDetail } from "@/components/moku/feed-view";
import type { Comment } from "@/components/moku/types";
import {
  COMMENT_ID,
  makeComment,
  makePost,
  makeProfile,
  PEER_ID,
  POST_ID,
  USER_ID,
} from "./helpers";

vi.mock("@/components/moku/notes-row", () => ({
  NotesRow: () => <div data-testid="notes-row" />,
}));

describe("FeedView & PostDetail interactions", () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.clearAllMocks();
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(window, "confirm").mockReturnValue(true);
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("prepends newly added comments at the top (newest-first) and decrements count on delete", async () => {
    const ownedPost = makePost({
      id: POST_ID,
      author: makeProfile({ id: USER_ID }),
      commentCount: 1,
    });
    const olderComment = makeComment({
      id: "44444444-4444-4444-8444-444444444441",
      author: makeProfile({ id: PEER_ID, username: "peer_user", displayName: "Peer User" }),
      text: "First older comment",
      createdAt: "2026-11-27T11:00:00.000Z",
    });
    const newestComment: Comment = makeComment({
      id: COMMENT_ID,
      author: makeProfile({ id: USER_ID, username: "viewer", displayName: "Viewer" }),
      text: "Brand new reply",
      createdAt: "2026-11-27T12:10:00.000Z",
    });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/feed?limit=")) {
        return new Response(JSON.stringify({ items: [ownedPost], nextCursor: null }), {
          status: 200,
        });
      }
      if (url === `/api/feed/${POST_ID}/comments` && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ items: [olderComment], nextCursor: null }), {
          status: 200,
        });
      }
      if (url === `/api/feed/${POST_ID}/comments` && init?.method === "POST") {
        return new Response(JSON.stringify({ comment: newestComment }), {
          status: 201,
        });
      }
      if (
        url === `/api/feed/${POST_ID}/comments/${COMMENT_ID}` &&
        init?.method === "DELETE"
      ) {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<FeedView viewerId={USER_ID} />);

    const commentsBtn = await screen.findByRole("button", { name: "Comments, 1" });
    fireEvent.click(commentsBtn);

    expect(await screen.findByText(/First older comment/)).toBeInTheDocument();

    // Only viewer's own comments get a Delete comment button (not olderComment by PEER_ID)
    expect(screen.queryByRole("button", { name: "Delete comment" })).toBeNull();

    const input = screen.getByLabelText("Write a comment");
    fireEvent.change(input, { target: { value: "Brand new reply" } });
    fireEvent.click(screen.getByRole("button", { name: "Reply" }));

    await waitFor(() => {
      expect(screen.getByText(/Brand new reply/)).toBeInTheDocument();
    });

    // Verify newest comment is prepended BEFORE the older comment
    const commentTexts = Array.from(
      document.querySelectorAll(".moku-comment p"),
    ).map((node) => node.textContent ?? "");
    expect(commentTexts).toHaveLength(2);
    expect(commentTexts[0]).toContain("Brand new reply");
    expect(commentTexts[1]).toContain("First older comment");
    expect(screen.getByRole("button", { name: "Comments, 2" })).toBeInTheDocument();

    // Delete the newly added comment by viewerId
    const deleteCommentBtn = screen.getByRole("button", { name: "Delete comment" });
    fireEvent.click(deleteCommentBtn);

    await waitFor(() => {
      expect(screen.queryByText(/Brand new reply/)).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Comments, 1" })).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/feed/${POST_ID}/comments/${COMMENT_ID}`,
      expect.objectContaining({ method: "DELETE" }),
    );
  });

  it("supports inline post edit for author posts, guards empty text-only posts, and hides edit on study cards/others", async () => {
    const ownTextPost = makePost({
      id: POST_ID,
      kind: "post",
      author: makeProfile({ id: USER_ID }),
      text: "Original post copy",
      imageUrl: null,
    });
    const ownPhotoPost = makePost({
      id: "33333333-3333-4333-8333-333333333334",
      kind: "post",
      author: makeProfile({ id: USER_ID }),
      text: "Photo caption",
      imageUrl: "/api/feed/33333333-3333-4333-8333-333333333334/image",
    });
    const ownStudyCard = makePost({
      id: "33333333-3333-4333-8333-333333333335",
      kind: "study_card",
      author: makeProfile({ id: USER_ID }),
      text: null,
      studySeconds: 1500,
      istDate: "2026-11-27",
    });
    const otherPost = makePost({
      id: "33333333-3333-4333-8333-333333333336",
      kind: "post",
      author: makeProfile({ id: PEER_ID, username: "other" }),
      text: "Someone else's post",
    });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/feed?limit=")) {
        return new Response(
          JSON.stringify({
            items: [ownTextPost, ownPhotoPost, ownStudyCard, otherPost],
            nextCursor: null,
          }),
          { status: 200 },
        );
      }
      if (url === `/api/feed/${POST_ID}` && init?.method === "PATCH") {
        return new Response(
          JSON.stringify({
            post: { ...ownTextPost, text: "Updated post copy" },
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<FeedView viewerId={USER_ID} />);

    expect(await screen.findByText("Original post copy")).toBeInTheDocument();

    // Only ownTextPost and ownPhotoPost get Edit post (not study_card, not otherPost)
    const editButtons = screen.getAllByRole("button", { name: "Edit post" });
    expect(editButtons).toHaveLength(2);

    // Open edit on text-only post -> Save disabled when emptied, Escape cancels
    fireEvent.click(editButtons[0]);
    const textarea = screen.getByLabelText("Edit post text");
    fireEvent.change(textarea, { target: { value: "   " } });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

    fireEvent.keyDown(textarea, { key: "Escape" });
    expect(screen.queryByLabelText("Edit post text")).toBeNull();
    expect(screen.getByText("Original post copy")).toBeInTheDocument();

    // Re-open, edit text, save -> updates via PATCH
    fireEvent.click(screen.getAllByRole("button", { name: "Edit post" })[0]);
    fireEvent.change(screen.getByLabelText("Edit post text"), {
      target: { value: "  Updated post copy  " },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(screen.getByText("Updated post copy")).toBeInTheDocument();
    });
    expect(fetchMock).toHaveBeenCalledWith(
      `/api/feed/${POST_ID}`,
      expect.objectContaining({
        method: "PATCH",
        body: JSON.stringify({ text: "Updated post copy" }),
      }),
    );

    // On photo post, Save remains enabled even if text is cleared
    fireEvent.click(screen.getAllByRole("button", { name: "Edit post" })[1]);
    fireEvent.change(screen.getByLabelText("Edit post text"), {
      target: { value: "" },
    });
    expect(screen.getByRole("button", { name: "Save" })).not.toBeDisabled();
  });

  it("updates PostDetail on edit and decrements comment count on comment delete", async () => {
    const detailPost = makePost({
      id: POST_ID,
      author: makeProfile({ id: USER_ID }),
      text: "Detail text",
      commentCount: 1,
    });
    const ownComment = makeComment({
      id: COMMENT_ID,
      author: makeProfile({ id: USER_ID }),
      text: "My comment",
    });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === `/api/feed/${POST_ID}` && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ post: detailPost }), { status: 200 });
      }
      if (url === `/api/feed/${POST_ID}/comments` && (!init?.method || init.method === "GET")) {
        return new Response(JSON.stringify({ items: [ownComment], nextCursor: null }), {
          status: 200,
        });
      }
      if (url === `/api/feed/${POST_ID}` && init?.method === "PATCH") {
        return new Response(
          JSON.stringify({ post: { ...detailPost, text: "Detail edited" } }),
          { status: 200 },
        );
      }
      if (url === `/api/feed/${POST_ID}/comments/${COMMENT_ID}` && init?.method === "DELETE") {
        return new Response(JSON.stringify({ deleted: true }), { status: 200 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<PostDetail id={POST_ID} viewerId={USER_ID} />);
    expect(await screen.findByText("Detail text")).toBeInTheDocument();
    expect(await screen.findByText(/My comment/)).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    fireEvent.change(screen.getByLabelText("Edit post text"), {
      target: { value: "Detail edited" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(screen.queryByRole("alert")).toBeNull();
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        `/api/feed/${POST_ID}`,
        expect.objectContaining({ method: "PATCH" }),
      );
    });
    expect(await screen.findByText("Detail edited")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Delete comment" }));
    await waitFor(() => {
      expect(screen.queryByText(/My comment/)).toBeNull();
    });
    expect(screen.getByRole("button", { name: "Comments, 0" })).toBeInTheDocument();
  });

  it("clears the edit error alert when cancelling via Cancel or Escape after a failed PATCH", async () => {
    const ownPost = makePost({
      id: POST_ID,
      kind: "post",
      author: makeProfile({ id: USER_ID }),
      text: "Original copy",
      imageUrl: null,
    });

    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/feed?limit=")) {
        return new Response(JSON.stringify({ items: [ownPost], nextCursor: null }), {
          status: 200,
        });
      }
      if (url === `/api/feed/${POST_ID}` && init?.method === "PATCH") {
        return new Response(JSON.stringify({ error: "Save failed." }), { status: 500 });
      }
      return new Response(JSON.stringify({}), { status: 404 });
    });

    render(<FeedView viewerId={USER_ID} />);
    expect(await screen.findByText("Original copy")).toBeInTheDocument();

    // 1) Failed PATCH followed by Cancel button clears alert and closes editor
    fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    fireEvent.change(screen.getByLabelText("Edit post text"), {
      target: { value: "Unsaved draft 1" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Save failed.");
    expect(screen.getByLabelText("Edit post text")).toHaveValue("Unsaved draft 1");

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByLabelText("Edit post text")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Original copy")).toBeInTheDocument();

    // 2) Failed PATCH followed by Escape key clears alert and closes editor
    fireEvent.click(screen.getByRole("button", { name: "Edit post" }));
    const textarea = screen.getByLabelText("Edit post text");
    fireEvent.change(textarea, { target: { value: "Unsaved draft 2" } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent("Save failed.");

    fireEvent.keyDown(screen.getByLabelText("Edit post text"), { key: "Escape" });
    expect(screen.queryByLabelText("Edit post text")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Original copy")).toBeInTheDocument();
  });
});
