const { randomUUID } = require("crypto");
const data = require("./data.json");

const pick = (list) => list[Math.floor(Math.random() * list.length)];

module.exports = {
  setUser(context, events, done) {
    const user = pick(data.users);
    const newName = `lt_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    Object.assign(context.vars, {
      userId: user.userId,
      email: user.email,
      token: user.token,
      password: data.password,
      postId: pick(data.hotPostIds),
      newUsername: newName,
      newEmail: `${newName}@loadtest.local`,
      // unique per virtual user, so the per-IP rate limiters don't trip
      ip: `lt-${randomUUID()}`,
    });
    return done();
  },

  // Keeps the first page's ids and cursor, like the frontend feed does
  saveFeed(requestParams, response, context, events, next) {
    if (response.statusCode === 200) {
      const { posts, nextCursor } = JSON.parse(response.body);
      context.vars.feed = posts.map((p) => p.postId);
      context.vars.cursorScore = nextCursor?.score;
      context.vars.cursorPostId = nextCursor?.postId;
    }
    return next();
  },

  saveAuthor(requestParams, response, context, events, next) {
    if (response.statusCode === 200) {
      context.vars.authorId = JSON.parse(response.body).post.userId;
    }
    return next();
  },

  voteBody(requestParams, context, events, next) {
    requestParams.json = {
      postId: Number(context.vars.postId),
      value: Math.random() < 0.8 ? 1 : -1,
    };
    return next();
  },

  commentBody(requestParams, context, events, next) {
    requestParams.json = {
      postId: Number(context.vars.postId),
      content: "Load test comment",
    };
    return next();
  },
};
