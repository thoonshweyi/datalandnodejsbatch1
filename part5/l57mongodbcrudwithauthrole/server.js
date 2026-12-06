import 'dotenv/config' // load .env
import express from "express";
import { fileURLToPath } from "url";
import path from "path";
import morgan from "morgan";
import {MongoClient, ObjectId} from "mongodb"
import {Server} from "socket.io";
import multer from "multer"

import bcrypt from "bcrypt";
import session from "express-session";
import MongoStore from "connect-mongo";

import fs from "fs"
import { title } from 'process';
import { isReadable } from 'stream';

// express app
const app = express()
const port = process.env.PORT || 5000;

// Set views folder 
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
// console.log(__dirname) // D:\datalandcouses\nodejsbatch1\part4\l27viewengine

// Register view engine, SET EJS as view engine 
app.set("view engine", "ejs")
app.set("views", path.join(__dirname, "views"));

const MAX_ABOUT_IMAGES = 5;

// middleware and static files
app.use(morgan("dev"));
app.use(express.static('public')); // http://localhost:3000/style.css
app.use(express.urlencoded({extended:true})) // ***** HTML FORM submit for post/put 
app.use(express.json()); // for JSON requests (from API Data)

// Serve Bootstrap files
app.use("/bootstrap",express.static(path.join(__dirname,"node_modules/bootstrap/dist/")));

// Serve Font Awesome files
app.use("/fontawesome",express.static(path.join(__dirname,"node_modules/@fortawesome/fontawesome-free")));

// Serve SWEETALERT2
app.use("/sweetalert2",express.static(path.join(__dirname,"node_modules/sweetalert2/dist")))

// Serve Toastify
app.use("/toastify",express.static(path.join(__dirname,"node_modules/toastify-js/src")))

// Start server
const expressServer = app.listen(port,()=>{
	console.log(`Server listening on http://localhost:${port}`);
});

// Socket.IO attached to server
const io = new Server(expressServer,{
	cors:{
		origin: "*", // for dev. In production set your domain
		methods: ["GET","POST"]
	}
});

// Sockeet events
io.on("connection",(socket)=>{
	console.log("Socket connected: ",socket.id);

	socket.on("join-user",(userId)=>{
		socket.join(`user:${userId}`);
	})

	socket.on("join-dashboard",()=>{
		socket.join("dashboard");
	})

	socket.on('join-post',(slug)=>{
		const roomname = `post:${slug}`;
		socket.join(roomname);

		const count = io.sockets.adapter.rooms.get(roomname).size || 0;
		io.to(roomname).emit("post:viewers",{slug,count});

	});

	socket.on('leave-post',(slug)=>{
		const roomname = `post:${slug}`;
		socket.leave(roomname);

		const count = io.sockets.adapter.rooms.get(roomname)?.size || 0;
		io.to(roomname).emit("post:viewers",{slug,count});
	});

	socket.on("disconnect",()=>{
		console.log("Socket disconnect: ",socket.id)
	});
});

// MongoDB Atlas URI
const dbName = process.env.DB_NAME;
const dbURL = process.env.MONGO_URI || "mongodb://127.0.0.1:27017";

// MongoDB client

let client;
let db;

// Helpers
function slugify(title){
	return 	String(title)
			.trim()
			.toLowerCase()
			.replace(/[^\w\s-]/g,'') // remove special chars
			.replace(/[\s_-]/g,"-") // spaces / underscores to dash
			.replace(/^-+|-+$/g,""); // trim (left or right)
}
// [^] = not, remove @#$!

// \w = word character (a-zstdCompress,A-Z,0-9,_)
// \s = white space

// g = global
// const text = "cat cow cat"
// text.replace(/cat/,'dog') // dog cow cat
// text.replace(/cat/g,'dog') // dog cow dog

// New Post One = new_post-one
// New Post One = new_post-one

async function createNotification(req,data){
	const notification = {
		userId: data.userId,
		fromUserId: data.fromUserId || null,
		type: data.type,
		message: data.message,
		postId: data.postId || null,
		postSlug: data.postSlug || null,
		isRead: false,
		createdAt: new Date(),
	}

	const result = await req.db.collection('notifications').insertOne(notification);
	const savedNotification = {
		_id: result.insertedId.toString(),
		...notification
	}

	req.io.to(`user:${data.userId.toString()}`).emit('notification:new',savedNotification);

	// Dasboard Update
	await emitDashboardUpdate(req);

	return savedNotification;
}

async function getdashboarddatas(db){
	const postsCount = await db.collection("posts").countDocuments();
	const usersCount = await db.collection("users").countDocuments();
	const commentsCount = await db.collection("comments").countDocuments();
	const notificationsCount = await db.collection("notifications").countDocuments();

	const latestPosts = await db.collection("posts").find().sort({createdAt: -1}).limit(5).toArray();
	const latestComments = await db.collection("comments").find().sort({createdAt: -1}).limit(5).toArray();
	const topLikedPosts = await db.collection("posts").aggregate([
		{
			$addFields:{
				likesCount:{$size: {$ifNull: ["$likes",[]]}},
				dislikesCount:{$size: {$ifNull: ["$dislikes",[]]}},
				bookmarksCount:{$size: {$ifNull: ["$bookmarks",[]]}},
			}
		},
		{$sort: {likesCount:-1}},
		{$limit: 5}
	]).toArray(); // Mongodb's Cursor Object, so we need to convert to array
	console.log("topLikedPosts: ",topLikedPosts);

	const trendingPosts = await db.collection('posts')
			.aggregate([
				{
					$lookup:{
						from: 'comments',
						localField: "_id",
						foreignField: "postId",
						as: "comments"
					}
				},
				{
					$addFields:{
						likesCount:{$size: {$ifNull: ["$likes",[]]}},
						dislikesCount:{$size: {$ifNull: ["$dislikes",[]]}},
						bookmarksCount:{$size: {$ifNull: ["$bookmarks",[]]}},
						viewCount: {$ifNull: ["$viewCount",0]},
						commentsCount: {$size: {$ifNull: ["$comments",[]]}},
					}
				},
				{
					$addFields:{
						trendingScore:{
							$add:[
								{$multiply: ["$likesCount",3]},
								{$multiply: ["$dislikesCount", -2]},
								{$multiply: ["$bookmarksCount",4]},
								{$multiply: ["$viewCount",1]},
								{$multiply: ["$commentsCount",5]},
							]
						}
					}
				},
				{
					$sort:{
						trendingScore: -1
					}
				},
				{
					$limit: 5
				}
			]).toArray(); // ; likeCount, dislikeCount, bookmarkCount, viewCount, commentCount

	return {
		postsCount,
		usersCount,
		commentsCount,
		notificationsCount,
		latestPosts,
		latestComments,
		topLikedPosts,

		trendingPosts
	}
}

async function emitDashboardUpdate(req){
	const dashboardDatas = await getdashboarddatas(req.db);

	req.io.to('dashboard').emit("dashboard:update",dashboardDatas);
}


async function uniqueslug(collection,baseSlug, ignoreId=null){
	let slug = baseSlug;
	let i = 0;

	while(true){
		const query = ignoreId ? {slug,_id:{$ne:ignoreId}}  : {slug}

		const exists = await collection.findOne(query,{projection:{_id:1}}); // {projection:{_id:1}} means only return the _id field

		if(!exists) return slug;

		i += 1;
		slug = `${baseSlug}-${i}`;
	}
}

// Connect to MongoDB
async function connectToMongoDB(){
	try{
		client = new MongoClient(dbURL);
		await client.connect();

		db = client.db(dbName);
		console.log("Conected to mongodb.");

	}catch(err){
		console.error("MongoDB connection error ",err);
		process.exit(1);
	}
}
connectToMongoDB()

// Session
 app.use(session({
	secret: process.env.SESSION_SECRET || "secretkey",
	resave: false, // don't save session if unmodified
	saveUninitialized: false, // don't create session until something stored
	store: MongoStore.create({
		mongoUrl: dbURL,
		dbName: dbName,
		collectionName:  "sessions"
	}),
	cookie: {
		maxAge: 1000 * 60 * 60 * 24, // 86,400,000 = 1 day, 1000 miliseconds per second x 60 seconds per minutes x 60 minutes per hour x 24 hours per day
		httpOnly: true
	}
}))



// Database Middleware
app.use((req,res,next)=>{
	if(!db) return res.status(503).send("Database is not connected. Pleasee try again later");

	req.db = db; // just nned for i you want to use req.db.collection()
	req.io = io;

	next();
});

// Make user data available in all EJS views Middleware
app.use((req,res,next)=>{
	console.log(res.locals);

	res.locals.currentuser = req.session.user || null;
	console.log(res.locals);
	console.log(req.session.user);


	next();
});


// My Family @ Photo 2026!!.jpg to 1773330136527-my-family-photo-2026.jpg

//=> Upload Image
const uploadDir = path.join(__dirname,"public","uploads");
if(!fs.existsSync(uploadDir)) fs.mkdirSync(uploadDir,{recursive:true}); // false(default) Only create ONE folter level, true Create parent folders automatically

const storage = multer.diskStorage({
	destination: (req, file, cb) => cb(null, uploadDir),
	filename: function (req, file, cb) {
		const ext = path.extname(file.originalname).toLowerCase(); //photo.JPG to .jpg
		const uniquename = file.originalname // family @ photo 2026!!.JPG 
								.replace(ext,"") // Remove .jpg
								.toLowerCase() // my family @ photo 2026!!
								.replace(/[^\w\s-]/g,"") // Remove Special Character, my family photo 2026, [^w] letters,+numbers+underscore , \s space
								.replace(/[\s_-]/g,"-") // my-family-photo-2026
								.replace(/^-+|-+$/g,""); // trim leading and ending dashes, my-family-photo-2026, /g remove all matches, "hello!!!", replace("!","") => "hello!!", "hello!!!".replace(/!/g,"") = "hello"
		
		const uniqueSuffix = `${Date.now()}-${uniquename}${ext}`;
		cb(null, uniqueSuffix);
  	}
})

// allow only image file
function fileFilter (req, file, cb) {
	console.log(file.mimetype); // image/png, image/jpeg

	if(!file.mimetype.startsWith('image/')){
		// return cb(null,false);
		return  cb(new Error('Only image files are allowed'),false);
	}

	cb(null, true)

}

const upload = multer({
	storage,
	fileFilter: fileFilter,
	limits: {
		fileSize: 2 * 1024 * 1024  // 2MB // 1KB 1024 bytes, 1MB = 1024 x 1024 bytes, 2 (MB) = 2 x 1024 (KB per MB) x 1024 (bytes per KB) = 3,145,728
	}
})

// => Auth Routes 

// auth check
function isAuth(req,res,next){
	if(!req.session.user){
		return res.redirect('/login');
	}
	next();
}

// auth Admin (bypass)
function isAdmin(req,res,next){
	if(!req.session.user){
		return res.redirect('/login');
	}

	if(req.session.user.role !== "admin"){
		return res.status(403).render("error",{
			title: "Forbidden",
			error: "You do not have permission to access this page."
		});
	}

	next();
}

// Admin (bypass) or owner access
function canManagePost(post,user){
	if(!post || !user){
		return false;
	}

	// admin bypass
	if(user.role === 'admin'){
		return true;
	}

	// normal user can manage only their own post
	return post.userId.toString() === user._id.toString();
}

// register
app.get('/register',(req,res)=>{
	return res.render("register",{
		title: "Register",
		error: null,
		formData: null
	});
});

app.post('/register',async (req,res)=>{
	try{
		const {username,email,password,cfmpassword} = req.body;
		
		if(!username || !email || !password || !cfmpassword){
			return res.render("register",{
				title: "Register",
				error: "All fields are required",
				formData: req.body
			});
		}

		if(password !== cfmpassword){
			return res.render("register",{
				title: "Register",
				error: "Password and Confirm Password do not match",
				formData: req.body
			});
		}

		const existinguser = await req.db.collection('users').findOne({
			email: email.trim().toLowerCase()
		});

		if(existinguser){
			return res.render("register",{
				title: "Register",
				error: "Email already exists",
				formData: req.body
			});
		}

		const hashedpassword = await bcrypt.hash(password,10); // 10 does not mean password length. salt rounds or cost factor

		const newuser = {
			username: username.trim(),
			email: email.trim().toLowerCase(),
			password: hashedpassword,
			role: "user",
			createdAt: new Date(),
			updatedAt: new Date()
		};

		const result = await req.db.collection("users").insertOne(newuser);

		// Store user data INFO session after successful registration
		req.session.user = {
			_id: result.insertedId.toString(),
			username: newuser.username,
			email: newuser.email,
			role: newuser.role
		}

		// Dasboard Update
		await emitDashboardUpdate(req);

		return res.redirect("/");


	}catch(error){
		console.error("Register Error: ",error);
		res.status(500).render("error", { 
			title: "Server Error",
			message: `Failed to register: ${error.message}`
		});
	}
});

// login
app.get('/login',(req,res)=>{
	return res.render("login",{
		title: "Login",
		error: null,
		formData: null
	});
});

app.post('/login',async (req,res)=>{
	try{
		const {email,password} = req.body;
		
		if(!email || !password){
			return res.render("login",{
				title: "Login",
				error: "Email and password are required",
				formData: req.body
			});
		}

		const existinguser = await req.db.collection('users').findOne({
			email: email.trim().toLowerCase()
		});

		if(!existinguser){
			return res.render("login",{
				title: "Login",
				error: "Invalid email or password",
				formData: req.body
			});
		}

		const ismatch = await bcrypt.compare(password,existinguser.password);

		if(!ismatch){
			return res.render("login",{
				title: "Login",
				error: "Invalid email or password",
				formData: req.body
			});
		}

		// Store user data INFO session after successful registration
		req.session.user = {
			_id: existinguser._id.toString(),
			username: existinguser.username,
			email: existinguser.email,
			role: existinguser.role || "user"
		}

		return res.redirect("/");

	}catch(error){
		console.error("Login Error: ",error);
		return res.status(500).render("error", { 
			title: "Server Error",
			message: `Failed to login: ${error.message}`
		});
	}
});

app.post('/logout',async (req,res)=>{
	// remove session
	req.session.destroy((err)=>{
		if(err){
			console.log("Logout error: ",err.message);
		}

		res.redirect("/login")
	});

});

// => Normal Routes
// Get route (with search + pagination)
app.get('/', async(req, res) => {

	try{
		// console.log(req);

		const page = Math.max(parseInt(req.query.page) || 1,1); // NaN ignore
		const limit = 2;
		const skip = (page - 1) * limit;

		// post = 4;
		// page = 2;
		// limit = 2
		// skip = (2-1) * 2 = 2 * 2 = 4

		const q = (req.query.q || "").trim();

		const filter = q ? {
			$or: [
				{title: {$regex:q,$options: "i"}},
				{subtitle: {$regex:q,$options: "i"}},
				{body: {$regex:q,$options: "i"}},
			]
		} : {};

		console.log("Fetching posts from MongoDB....");

		const posts = await db.collection('posts')
						.find(filter)
						.sort({createdAt:-1})
						.skip(skip)
						.limit(limit)
						.toArray(); // Newest first
		// console.log(`Found ${posts.length} posts in database`);

		const total = await db.collection('posts').countDocuments(filter);

		const totalpages = Math.max(Math.ceil(total/limit),1);

		res.render('index',{ 
			title: "Home Page", 
			posts: posts,
			postsCount: posts.length,
			total,
			page,
			totalpages,
			limit,
			q
		});
		
	}catch(error){
		console.error("Error fetching posts from MongoDB.",error)
		
		return res.status(500).render('error',{
			title: "Database Error",
			error: "Failed to load posts from database. Please try again later."
		})
	}
})

// Start About Page


// app.get('/about', (req, res) => {
// 	res.render("about", { title: "About Page" });
// })

app.get('/about', async (req, res) => {
	try{
		let aboutpage = await req.db.collection('pages').findOne({slug:"about"});

		if(!aboutpage){
			const defaultAbout = {
				slug: 'about',
				title: 'About Page',
				body: "This is the default about page content.",
				imageurls: [],
				createdAt: new Date(),
				updatedAt: new Date()
			}

			const result = await req.db.collection('pages').insertOne(defaultAbout);
			aboutpage = {_id: result.insertId,...defaultAbout};
		}

		return res.render('about',{	
			title: 'About Page',
			aboutpage
		});
	}catch(error){
		console.error("Error loading About Page",error)
		res.status(500).render('error',{
			title: "Server Error",
			message: "Failed to load about page"
		})
	}
})

app.get('/about/edit',isAuth, async (req, res) => {
	try{
		let aboutpage = await req.db.collection('pages').findOne({slug:"about"});

		if(!aboutpage){
			res.status(404).render('404',{
				title: "404",
			});
		}

		// make sure imageurls is always an array
		aboutpage.imageurls = Array.isArray(aboutpage.imageurls) ? aboutpage.imageurls : [];

		return res.render('aboutedit',{	
			title: 'Edit About Page',
			error: null,
			aboutpage,
			maxImages: MAX_ABOUT_IMAGES
		});
	}catch(error){
		console.error("Error loading About Edit Page",error)
		res.status(500).render('error',{
			title: "Server Error",
			message: "Failed to load about about page"
		})
	}
})

app.post('/about/edit',isAuth, upload.array('images',MAX_ABOUT_IMAGES), async (req, res) => {
	try{
		const {title,body} = req.body;

		let aboutpage = await req.db.collection('pages').findOne({slug:"about"});
		if(!aboutpage){
			// Multer may already have saved new files
			// so We need to Remove them because update cannot continue
			cleanupNewUploads(req.files);

			return res.status(404).render('404',{title: "404"});
		}

		// old images (Current existing images)
		let existingImages =  Array.isArray(aboutpage.imageurls) ? aboutpage.imageurls : [];

		// Validate title + body
		if(!title || !body){
			return res.status(422).render('aboutedit',{
				title: 'Edit About Page',
				error: "Title and Body are required",
				aboutpage: {
					...aboutpage,
					title,
					body,
					imageurls: existingImages
				},
				maxImages: MAX_ABOUT_IMAGES
			});
		}

		let removeImages = req.body.removeImages || [];

		// One input may become string,
		// Multiple inputs become array
		if(!Array.isArray(removeImages)){
			removeImages = [removeImages];
		}

		const safeRemoveImages = removeImages.filter(imageURL => existingImages.includes(imageURL));
		// existing images user kept
		const keptImages = existingImages.filter(imageURL => !safeRemoveImages.includes(imageURL));
		// newly uploaded images
		const newImages = (req.files || []).map(file => `/uploads/${file.filename}`);

		const finalImages = [
			...keptImages,
			...newImages
		]

		// maximum 5 images total
		if(finalImages.length > MAX_ABOUT_IMAGES){
			// don't keep these newly uploaded files
			await cleanupNewUploads(req.files);

			return res.status(422).render('aboutedit',{
				title: 'Edit About Page',
				error:`About Page can contain maximum ${MAX_ABOUT_IMAGES} images.`,
				aboutpage: {
					...aboutpage,
					title,
					body,
					imageurls: existingImages
				},
				maxImages: MAX_ABOUT_IMAGES
			});
		}

		const updateData = {
			title: title.trim(),
			body: body.trim(),
			imageurls: finalImages,
			updatedAt: new Date()
		};

		const result = await req.db.collection('pages').updateOne(
			{slug: "about"},
			{$set: updateData}
		)

		if(result.matchedCount === 0){
			await cleanupNewUploads(req.files);
			return res.status(404).render('404',{title: "404"})
		}

		// MongoDB update succeeded Now delete removed old physical files
		await deleteUploadedImages(safeRemoveImages);


		return res.redirect("/about");
	
	}catch(error){
		console.error("Error updating About Page",error)

		// if something files after Multer uploaded files
		// don't leave unused files on disk
		await cleanupNewUploads(req.files);

		return res.status(500).render('error',{
			title: "Server Error",
			message: `Failed to update about page ${error.message}`
		})
	}
})

async function cleanupNewUploads(files = []){
	const uploadURLS = files.map(file=> `/uploads/${file.filename}`); // ['/uploads/icon1.png','/uploads/icon2.png']
	await deleteUploadedImages(uploadURLS);
}

async function deleteUploadedImages(imageURLs= []){
	const uniqueImages =[...new Set(imageURLs.filter(Boolean))]; // ['/uploads/icon1.png','uploads/icon2.png'], Boolean = null, undefined, "", NaN, false

	// Sequential (50mx x 3 files = 150ms)
	// for(const img of uniqueImages){
	// 	deleteUploadedImage(img);
	// }

	// Parallel Method
	await Promise.all(uniqueImages.map(imageURL=>deleteUploadedImage(imageURL)));

	// await Promise.all([
	// 	Promise<pending>, // /uploads/icon1.png
	// 	Promise<pending>, // /uploads/icon2.png
	// 	Promise<pending>, // /uploads/icon3.png
	// ])
	// 50ms = 50ms
}

async function deleteUploadedImage(imageURL){
	if(!imageURL || typeof imageURL !== "string"){
		// console.error("image type must be string.")
		return;
	}

	// /view/layout/head.ejs
	// /uploads/icon1.png
	if(!imageURL.startsWith('/uploads/')){
		console.log("Skip insafe imae path: ",imageURL);
		return ;
	}

	const relativePath = imageURL.replace(/^\/+/,"");

	const fullPath = path.join(__dirname,"public",relativePath);

	try{
		await fs.promises.unlink(fullPath);
		console.log("Deleted image: ",imageURL);
	}catch(error){
		// ENOENT = Error No Entry (No file)
		if(error.code !== "ENOENT"){
			console.log("Image delete error: ",error.message);
		}
	}

}

app.get('/about-us', (req, res) => {
	res.redirect("/about");
})

// End About Page


app.get('/posts/create',isAuth, (req, res) => {
	res.render("create", { 
		title: "Create Page",
		error: null,
		formData: null
	});
})

app.post('/posts/create',isAuth, upload.single('image'), async (req,res)=>{
	try{
		const {title,subtitle,body} = req.body;
		console.log(title,subtitle,body)

		// validation
		if(!title || !subtitle || !body){
			return res.render("create", { 
				title: "Create Page",
				error: `All fields are required`,
				formData: req.body
			});
		}

		const baseslug = slugify(title);

		// optional
		if(!baseslug){
			return res.render("create",{
				title: "Create New Post",
				error: "Title is not valid to generate slug",
				formData: req.body
			});
		}
		const postcol = req.db.collection('posts');
		const slug = await uniqueslug(postcol,baseslug);

		// multer file info
		const imageURL = req.file ? `/uploads/${req.file.filename}` : null;

		// prepare post data
		const newPost = {
			title: title.trim(),
			slug,
			subtitle: subtitle.trim(),
			body: body.trim(),
			imageURL,
			userId: new ObjectId(req.session.user._id),
			authorName: req.session.user.username,
			createdAt: new Date()
		}

		const result = await db.collection('posts').insertOne(newPost);
		console.log("Post created with ID",result.insertedId);

		// Socket.IO 
		req.io.emit('posts:created',{
			title: newPost.title,
			slug: newPost.slug,
			imageURL: newPost.imageURL,
			createdAt: newPost.createdAt
		});

		// Dashboard Update
		await emitDashboardUpdate(req);

		// show success message 
		// return res.render("success", { 
		// 	title: "Success",
		// 	message: `Post created successfully`,
		// 	postId: result.insertedId
		// });

		// redirect to single page
		return res.redirect(`/posts/${slug}`);

	}catch(error){
		console.error("Error creating post: ",error);
		res.render("create", { 
			title: "Create Page",
			error: `Failed to create post: ${error.message}`,
			formData: req.body
		});
	}
})

// Start Single Post Detail Page (by id)
// app.get("/posts/:id",async(req,res)=>{
// 	try{
// 		const {id} = req.params;

// 		if(!ObjectId.isValid(id)){
// 			return res.status(400).render("error",{
// 				title: "Invalid ID",
// 				error: "Post ID is not valid."
// 			});
// 		}

// 		const post = await req.db.collection('posts').findOne({_id: new ObjectId(id)});

// 		if(!post){
// 			return res.status(404).render("404",{title: "404"});
// 		}

// 		return res.render('details',{
// 			title: "Post Details",
// 			post
// 		})
// 	}catch(error){
// 		console.error("Error fetching single post: ",error);
// 		res.status(500).render("error",{
// 			title: "Server Error",
// 			error: ""
// 		})
// 	}
// });
// End Single Post Detail Page (by id)

// Search Suggestion API
app.get("/api/search-suggestions",async(req,res)=>{
	try{
		const q = (req.query.q || "").trim();

		if(!q){
			return res.json({
				success: false,
				suggestions: []
			});
		}

		const searchedFilter = q ? {
								$or: [
									{title: {$regex: q, $options: "i"}},
									{subtitle: {$regex: q, $options: "i"}},
									{body: {$regex: q, $options: "i"}},
								]
							} : {};
		const suggestions = await req.db.collection("posts")
							.find(searchedFilter)
							.project({
								title:1,
								slug:1,
								subtitle:1,
							})
							.sort({createdAt:-1})
							.limit(8)
							.toArray();
			
		return res.json({
			success: true,
			suggestions
		});
	}catch(error){
		console.log("Search Suggestion error: ",error);

		return res.status(500).json({
			success: false,
			message: error.message
		});
	}
});


// Start Single Post Detail Page (by slug) + Related Posts

app.get("/posts/:slug",async(req,res)=>{
	try{
		const {slug} = req.params;

		// increase post view count
		const postData = await req.db.collection('posts').findOneAndUpdate(
			{slug},
			{
				$inc: {viewCount:1},
				$set: {lastViewAt: new Date()}
			},
			{
				returnDocument: "after" // fetch update data at the same time
			}
		);

		if(!postData){
			return res.status(404).render("404",{title: "404"});
		}

		// Related Posts
		const words = `${postData.title} ${postData.subtitle}`
						.toLowerCase()
						.split(/\s+/)
						.filter(word=>word.length >= 3)
						.slice(0,6);

						// > ["post", "one", "Lorem", "Ispum", "is", "simple", "the", "dummy", "text", "of", "the", "printing"] 
						// > ["post", "one", "Lorem", "Ispum", "simple", "the", "dummy", "text", "the", "printing"]  
						// > ["post", "one", "Lorem", "Ispum", "simple", "the"] 

		const relatedFilter = {
								_id: {$ne: postData._id},
								$or: words.map(word=>({
									$or: [
										{title: {$regex:word, $options: "i"}},
										{subtitle: {$regex:word, $options: "i"}},
										{body: {$regex:word, $options: "i"}},
									]
								}))
							};

		const relatedPosts = words.length > 0 ? await req.db.collection('posts')
							.find(relatedFilter)
							.project({
								title:1,
								slug:1,
								subtitle:1,
								imageURL:1,
								createdAt:1
							})
							.sort({createdAt:-1})
							.limit(4)
							.toArray() : [];

		const comments = await req.db.collection('comments').find({postId: postData._id}).sort({createdAt: -1}).toArray();

		// Dashboard Update
		await emitDashboardUpdate(req);
		
		return res.render('details',{
			title: postData.title,
			post: postData,
			comments,
			commentError: null,

			relatedPosts
		})
	}catch(error){
		console.error("Error fetching single post: ",error);
		res.status(500).render("error",{
			title: "Server Error",
			error: "Failed to load post details"
		})
	}
});
// End Single Post Detail Page (by slug)

//=> Comment Start

// comment view
app.post("/posts/:slug/comments",isAuth,async(req,res)=>{

	try{
		const {slug} = req.params;
		const { message} = req.body;

		const user = req.session.user || null;

		const post = await req.db.collection('posts').findOne({slug});

		if(!post){
			return res.status(404).render("404",{title: "404"});
		}

		if(!message || !message.trim()){
			const comments =   await req.db.collection('comments')
				.find({postId: post._id})
				.sort({createdAt: -1})
				.toArray();

			return res.render('details',{
				title: post.title,
				post,
				comments,
				commentError: "Comment is required",
				user
			})
		}

		const newcomment = {
			postId: post._id,
			userId: new ObjectId(user._id),
			name: user.username,
			message: message.trim(),
			createdAt: new Date()
		}

		const result = await req.db.collection('comments').insertOne(newcomment);

		const savedComment = {
			_id: result.insertedId.toString(),
			name: newcomment.name,
			message: newcomment.message,
			createdAt: newcomment.createdAt
		}

		// Notification (only create comment, not when editing, removig)
		if(post.userId && post.userId.toString() !== user._id){
			await createNotification(req,{
				userId: post.userId,
				fromUserId: user._id,
				type: "comment",
				message: `${user.username} comment on your post`,
				postId: post._id,
				postSlug: post.slug
			})
		}

		
		// Real-time: send to people who are on this single post
		req.io.to(`post:${slug}`).emit('comments:created',{
			slug,
			comment: savedComment
		})

		// Dasboard Update
		await emitDashboardUpdate(req);

		return res.redirect(`/posts/${slug}`);

	}catch(error){
		console.error("Error fetching single post: ",error);
		res.status(500).render("error",{
			title: "Server Error",
			error: `Failed to create comment: ${err.message}`
		})
	}
});

// comment edit
app.post("/comments/:id/edit",isAuth,async(req,res)=>{
	try{
		const {id} = req.params;
		const {editmessage} = req.body
		if(!ObjectId.isValid(id)){
			// THROW ERROR
			return res.status(400).render("error",{
				title: "Invalid ID",
				error: `Comment ID is not valid`,
			});
		}

		const _id = new ObjectId(id);

		const comment = await req.db.collection('comments').findOne({_id});

		if(!comment) return res.status(404).render("404",{title: "404"});

		// update only comment owner
		console.log(comment.userId, comment.userId.toString() !== req.session.user._id)
		if(!comment.userId || comment.userId.toString() !== req.session.user._id){
			return res.status(403).render("error",{
				title: "Forbidden",
				error: `You can update only your own comment.`,
			});
		}


		await req.db.collection('comments').updateOne(
			{_id},
			{
				$set:{
					message: editmessage.trim(),
					updatedAt: new Date()
				}
			}
		)

	
		const post = await req.db.collection("posts").findOne({_id: comment.postId});
		if(!post){
			return res.redirect('/');
		}

		// Socket.IO 
		req.io.to(`post:${post.slug}`).emit('comments:updated',{
			comment: {
				_id: comment._id.toString(),
				message: editmessage.trim(),
				updatedAt: new Date()
			}
		});

		
		// Dasboard Update
		await emitDashboardUpdate(req);

		// redirect to home
		// return res.redirect('/');

		return res.redirect(`/posts/${post.slug}`);
		
	}catch(error){
		console.error("Error uptading comment",error);
		res.status(500).render("error",{
			title: "Server Error",
			error: `Failed to update comment: ${error.message}`,
		})
	}
})

// comment delete
app.post("/comments/:id/delete",isAuth,async(req,res)=>{
	try{
		const {id} = req.params;

		if(!ObjectId.isValid(id)){
			// THROW ERROR
			res.status(400).render("error",{
				title: "Invalid ID",
				error: `Comment ID is not valid`,
			})
		}

		const _id = new ObjectId(id);
		const comment = await req.db.collection("comments").findOne({_id});
		if(!comment) res.status(404).render('404',{title: "404"});

		// allow only owner
		if(!comment.userId && comment.userId.toString() !== req.session.user._id){
			return res.status(403).render("error",{
				title: "Forbidden",
				error: `You can delete only your own comments.`,
			})
		}

		const result = await req.db.collection('comments').deleteOne({_id});

		if(result.deletedCount === 0){
			return res.status(404).render("404",{title: "404"});
		}



		// redirect back to the same post
		const post = await req.db.collection('posts').findOne({_id: comment.postId})

		if(!post){
			return res.redirect("/");
		}

		// Socket.IO remove deleted comment from all users viewing this post
		req.io.to(`post:${post.slug}`).emit('comments:deleted',{
			commentId: comment._id.toString()
		});

		// Dasboard Update
		await emitDashboardUpdate(req);

		// redirect back to the same post
		return res.redirect(`/posts/${post.slug}`);
		
	}catch(error){
		console.error("Error deleting comment",error);
		res.status(500).render("error",{
			title: "Server Error",
			error: `Failed to load delete comment: ${error.message}`,
		})
	}
})

// Comment End

// Like / Dislike Start
// Like Post
app.post("/posts/:slug/like",isAuth,async(req,res)=>{

	try{
		const {slug} = req.params;

		const userid = new ObjectId(req.session.user._id);

		const post = await req.db.collection('posts').findOne({slug});

		if(!post){
			return res.status(404).json({
				success: false,
				error: `Post not found.`
			});
		}

		const alreadyLiked = post.likes?.some(id => id.toString() === userid.toString()); //return true / false
		if(alreadyLiked){
			// remove like 

			await req.db.collection('posts').updateOne(
				{slug},
				{
					$pull: {
						likes: userid
					}
				}
			);
		}else{
			// add like and remove dislike

			await req.db.collection('posts').updateOne(
				{slug},
				{
					$addToSet: {
						likes: userid
					},
					$pull: {
						dislikes: userid
					}
				}
			);
		}

		// IMPORTANT: fetch updatead post after updateOne()
		const updatePost =  await req.db.collection('posts').findOne({slug});

		const payload = {
			slug,
			likesCount: updatePost.likes?.length || 0,
			dislikesCount: updatePost.dislikes?.length || 0,
			liked: updatePost.likes?.some(id => id.toString() === userid.toString()) || false,
			disliked: updatePost.dislikes?.some(id => id.toString() === userid.toString()) || false,
		}

	
		// Real-time: send to people who are on this single post
		req.io.to(`post:${slug}`).emit('likedislike:reaction',payload);

		// Notification (only create comment, not when editing, removig)
		if(!alreadyLiked && updatePost.userId && updatePost.userId.toString() !== req.session.user._id){
			await createNotification(req,{
				userId: updatePost.userId,
				fromUserId: userid,
				type: "like",
				message: `${req.session.user.username} liked on your post`,
				postId: updatePost._id,
				postSlug: updatePost.slug
			})
		}

		// Dasboard Update
		await emitDashboardUpdate(req);

		return res.status(200).json({
			success: true,
			data: payload
		});

	}catch(error){
		console.error("Like post error: ",error);
		return res.status(500).json({
			success: false,
			error: `Failed to like post: ${error.message}`
		})
	}
});


// Dislike Post
app.post("/posts/:slug/dislike",isAuth,async(req,res)=>{

	try{
		const {slug} = req.params;

		const userid = new ObjectId(req.session.user._id);

		const post = await req.db.collection('posts').findOne({slug});

		if(!post){
			return res.status(404).json({
				success: false,
				error: `Post not found.`
			});
		}

		const alreadyDisliked = post.dislikes?.some(id => id.toString() === userid.toString()); //return true / false
		if(alreadyDisliked){
			// remove dislike 

			await req.db.collection('posts').updateOne(
				{slug},
				{
					$pull: {
						dislikes: userid
					}
				}
			);
		}else{
			// add dislike and remove like

			await req.db.collection('posts').updateOne(
				{slug},
				{
					$addToSet: {
						dislikes: userid
					},
					$pull: {
						likes: userid
					}
				}
			);
		}

		// IMPORTANT: fetch updatead post after updateOne()
		const updatePost =  await req.db.collection('posts').findOne({slug});

		const payload = {
			slug,
			likesCount: updatePost.likes?.length || 0,
			dislikesCount: updatePost.dislikes?.length || 0,
			liked: updatePost.likes?.some(id => id.toString() === userid.toString()) || false,
			disliked: updatePost.dislikes?.some(id => id.toString() === userid.toString()) || false,
		}

	
		// Real-time: send to people who are on this single post
		req.io.to(`post:${slug}`).emit('likedislike:reaction',payload);

		// Dasboard Update
		await emitDashboardUpdate(req);

		return res.status(200).json({
			success: true,
			data: payload
		});

	}catch(error){
		console.error("Dislike post error: ",error);
		return res.status(500).json({
			success: false,
			error: `Failed to disike post: ${error.message}`
		})
	}
});

// Like / Dislike End

// Start Bookmark
	// save/saved
	app.post("/posts/:slug/bookmark",isAuth,async(req,res)=>{

		try{
			const {slug} = req.params;

			const userid = new ObjectId(req.session.user._id);

			const post = await req.db.collection('posts').findOne({slug});

			if(!post){
				return res.status(404).json({
					success: false,
					error: `Post not found.`
				});
			}

			const alreadyBookmarked = post.bookmarks?.some(id => id.toString() === userid.toString()); //return true / false
			if(alreadyBookmarked){
				// remove like 
				await req.db.collection('posts').updateOne(
					{slug},
					{
						$pull: {
							bookmarks: userid
						}
					}
				);
			}else{
				// add bookmark

				await req.db.collection('posts').updateOne(
					{slug},
					{
						$addToSet: {
							bookmarks: userid
						},
					}
				);
			}

			// IMPORTANT: fetch updatead post after updateOne()
			const updatePost =  await req.db.collection('posts').findOne({slug});

			const payload = {
				slug,
				bookmarksCount: updatePost.bookmarks?.length || 0,
				bookmarked: updatePost.bookmarks?.some(id => id.toString() === userid.toString()) || false,
			}

		
			// Real-time: send to people who are on this single post
			req.io.to(`post:${slug}`).emit('bookmarked:reaction',payload);

			// Dasboard Update
			await emitDashboardUpdate(req);

			return res.status(200).json({
				success: true,
				data: payload
			});

		}catch(error){
			console.error("Bookmark error: ",error);
			return res.status(500).json({
				success: false,
				error: `Failed to bookmark post: ${error.message}`
			})
		}
	});

	// fetch bookmarked
	app.get("/savedposts",isAuth,async(req,res)=>{
		try{
			const userId = new ObjectId(req.session.user._id);

			const posts = await req.db.collection('posts').find({
				bookmarks: userId
			}).sort({createdAt: -1}).toArray();
			console.log("User",userId);

			console.log("Posts",posts);

			return res.render('savedposts',{
				title: "Saved Posts",
				posts
			});
		}catch(error){
			console.error("Saved post error: ",error);
			return res.status(500).json({
				success: false,
				error: `Failed to load saved posts: ${error.message}`
			})
		}
	});

// End Bookmark

// Start Notifications

	// fetch notifications
	app.get("/notifications",isAuth,async(req,res)=>{
		try{
			const userId = new ObjectId(req.session.user._id);

			const notifications = await req.db.collection('notifications').find({userId}).sort({createdAt: -1}).limit(50).toArray();

			return res.render('notifications',{
				title: "Notifications",
				notifications
			});
		}catch(error){
			console.error("Notofication error: ",error);
			return res.status(500).render("error",{
				title: "Server Error",
				error: `Failed to load notification: ${error.message}`
			});
		}
	});
	app.get('/notifications/count',isAuth,async(req,res)=>{
		try{
			const userId = new ObjectId(req.session.user._id);

			const count = await req.db.collection('notifications').countDocuments({
				userId,
				isRead: false
			});

			return res.json({
				success: true,
				count
			});
		}catch(error){
			console.error("Notofication count error: ",error);
			return res.status(500).json({
				success: false,
				message: `Failed to load notification: ${error.message}`
			});
		}
	});

	app.post('/notifications/read-all',isAuth,async(req,res)=>{
		try{
			const userId = new ObjectId(req.session.user._id);

			await req.db.collection('notifications').updateMany({
				userId,
				isRead: false
			},{
				$set:{
					isRead: true,
					readAt: new Date()
				}
			});

			return res.redirect("/notifications");
		}catch(error){
			console.error("Notofication count error: ",error);
			
			return res.status(500).render('error',{
				title: "Server Error",
				error: `Failed to mark notification read: ${error.message}`
			})
		}
	});
// End Notifications

// Start Dashboard
app.get("/dashboard",isAuth,isAdmin,async(req,res)=>{
	try{
		const dashboardDatas = await getdashboarddatas(req.db);

		return res.render('dashboard',{
			title: "Dashboard",
			...dashboardDatas
		});
	}catch(error){
		console.error("Dashboard error: ",error);
		return res.status(500).render("error",{
			title: "Server Error",
			error: `Failed to load dashboard: ${error.message}`
		});
	}
});

// End Dashboard

// Edit Start
app.get("/posts/:id/edit",isAuth,async(req,res)=>{
	try{
		const {id} = req.params;

		if(!ObjectId.isValid(id)){
			// THROW ERROR
			return res.status(400).render("error",{
				title: "Invalid ID",
				error: `Post ID is not valid`,
			})
		}

		// const post = await db.collection('posts').findOne({_id: new ObjectId(id)});
		const post = await req.db.collection('posts').findOne({_id: new ObjectId(id)});

		if(!post) return res.status(404).render("404",{title:"404 Not Found"});

		// Authorization
		if(!canManagePost(post,req.session.user)){
			return res.status(403).render("error",{
				title: "Forbidden",
				error: `You can edit only your own posts`,
			})
		}

		res.render("edit",{
			title: "Edit Post",
			error: null,
			post
		})
	}catch(error){
		console.error("Error edit page",error);
		res.render("error",{
			title: "Server Error",
			error: `Failed to load edit page: ${error.message}`,
		})
	}
})
// Edit End



app.post("/posts/:id/edit",isAuth, upload.single('image'),async(req,res)=>{
	try{
		const {id} = req.params;
		const {title,subtitle,body} = req.body
		if(!ObjectId.isValid(id)){
			// THROW ERROR
			return res.status(400).render("error",{
				title: "Invalid ID",
				error: `Post ID is not valid`,
			});
		}

	

		// reload old post to refill form

		// const post = await db.collection('posts').findOne({_id: new ObjectId(id)});
		// const post = await req.db.collection('posts').findOne({_id: new ObjectId(id)});
		
		const postCol = req.db.collection('posts');
		const _id = new ObjectId(id);

		const existing = await postCol.findOne({_id});

		if(!existing) return res.status(404).render("404",{title: "404"});

		if(!title?.trim() || !subtitle?.trim() || !body?.trim()){
			// Multer may already upload image. so we need to remove it if request is forbidden.
			if(req.file){
				const newImagePath = path.join(__dirname,"public","uploads",req.file.filename);
				fs.unlink(newImagePath,()=>{}); 
			}

			// 422 unprocessable
			return res.status(422).render("edit", { 
				title: "Edit Post",
				error: `All fields are required`,
				post: {
					...existing,
					title,
					subtitle,
					body
				}
			});
		}


		let setnewslug = existing.slug; // post-five to post-six
		const newbaseslug = slugify(title);

		if(newbaseslug && title.trim() !== existing.title){
			setnewslug = await uniqueslug(postCol,newbaseslug,_id);
		}

		// image logic
		let imageURL = existing.imageURL || null;

		if(req.file){
			imageURL = `/uploads/${req.file.filename}`;

			// delete old file
			if(existing.imageURL){
				// existing.imageURL = `/uploads/1773590516998-adorable-puppy-sitting-on-green-grass-photo.jpg`
				// const oldpath = path.join(__dirname,"public",existing.imageURL); // **** "l44mongodbcrudwithimage/public//uploads/1773590516998-adorable-puppy-sitting-on-green-grass-photo.jpg"
				
				// remove extra /
				const oldpathsafe = path.join(__dirname,"public",existing.imageURL).replace( /^\/+/ ,""); // // **** "l44mongodbcrudwithimage/public//uploads/1773590516998-adorable-puppy-sitting-on-green-grass-photo.jpg"
				fs.unlink(oldpathsafe,(err)=>{
					if (err) console.log("OLd image delete error:",err.message);
				})
			}
		}	

		const updateData = {
			title: title.trim(),
			subtitle: subtitle.trim(),
			slug: setnewslug,
			body: body.trim(),
			imageURL,
			updatedAt: new Date()
		};

		const result = await req.db.collection("posts").updateOne(
			{_id:new ObjectId(id)},
			{$set: updateData}
		);

		if(result.matchedCount === 0){
			return res.status(404).render("404",{title: "404"});
		}

		// Socket.IO 
		req.io.emit('posts:updated',{
			id,
			title: updateData.title,
			slug: setnewslug,
			imageURL: updateData.imageURL,
			updatedAt: updateData.updatedAt
		});

		// Dasboard Update
		await emitDashboardUpdate(req);

		// redirect to home
		// return res.redirect('/');

		return res.redirect(`/posts/${setnewslug}`);
		
	}catch(error){
		console.error("Error uptading page",error);
		res.status(500).render("error",{
			title: "Server Error",
			error: `Failed to update post: ${error.message}`,
		})
	}
})

// Delete Start
app.post("/posts/:id/delete",isAuth,async(req,res)=>{
	try{
		const {id} = req.params;

		if(!ObjectId.isValid(id)){
			// THROW ERROR
			res.status(400).render("error",{
				title: "Invalid ID",
				error: `Post ID is not valid`,
			})
		}

		const existing = await req.db.collection("posts").findOne({_id: new ObjectId(id)});
		if(!existing) res.status(404).render('404',{title: "404"});

		// Authorization
		if(!canManagePost(existing,req.session.user)){
			return res.status(403).render("error",{
				title: "Forbidden",
				error: `You can delete only your own posts`,
			})
		}

		// const result = await db.collection('posts').deleteOne({_id: new ObjectId(id)});
		const result = await req.db.collection('posts').deleteOne({_id: new ObjectId(id)});

		if(result.deletedCount === 0){
			return res.status(404).render("404",{title: "404"});
		}

		// delete image if file exists
		if(existing.imageURL){
			// remove extra /
			const oldpathsafe = path.join(__dirname,"public",existing.imageURL).replace( /^\/+/ ,""); // // **** "l44mongodbcrudwithimage/public//uploads/1773590516998-adorable-puppy-sitting-on-green-grass-photo.jpg"
			fs.unlink(oldpathsafe,(err)=>{
				if(err){
					console.log("Image delete error:",err.message);
				}else{
					console.log("Deleted image: ",existing.imageURL);
				}
			})
		}

		// Socket.IO 
		req.io.emit('posts:deleted',{id});

		// Dasboard Update
		await emitDashboardUpdate(req);

		// redirect to home
		return res.redirect('/');
		
	}catch(error){
		console.error("Error deleting post",error);
		res.render("error",{
			title: "Server Error",
			error: `Failed to load delete post: ${error.message}`,
		})
	}
})
// Delete End



// 404 (note : that must be bottom line) **
app.use((req, res) => {
	return res.status(404).render("404", { title: '404' })
})



// Shutdown		( SIGINT = Signal Intterupt, raised when you press ctrl+c , woking with terminal )
process.on("SIGINT",async ()=>{

	try{

		if(client) await client.close();
		
		console.log("MongoDB connection closed through app termination");
	}finally{
		process.exit(0);
	}

});


// nodemon server.js

// <%= %> = output value
// <% %> = no putput value(logic only)

// output =
// Logic code doesn't use =


// app.use(express.urlencoded({extended:true})) // for parsing application/x-www-form-urlencoded
// html -> form ( default = URL encoded format ) -> server  (need to decode)

// eg . form = name=su%su&age=20&city="yangon"
// eg. server = username=su su, city=yangon

// before middleware
// app.post("/createuser",(req,res)=>{
// 	console.log(req.body); 	// undefined
// })


// after middleware
// app.post("/createuser",(req,res)=>{
// 	console.log(req.body); // {name: "su su",age:20}

// 	const name = req.body.name;
// 	const age = req.body.age;
// })

// => extended: true
		// nexted objects or array support

		// after parse
		// {
		// 	user:{
		// 		name: "su su",
		// 		age:20,
		// 	},
		// 	hobbies:['readomg','coding']
		// }

// => extended: false
		// key value pair
		// no nested objects


// slug
// Post Three new topic
// post-three-new-topic



// some()
// return true or false

// arrys.some(array=>(condition)); 

// const nums = [10,20,30,40,50];
// const result = nums.some(num=>num > 25); 

// Iteration 1: 10 > 25 = false
// Iteration 2: 20 > 25 = false
// Iteration 3: 30 > 25 = true
// Iteration stop immediately = true


// ------------------------------------------------------------------------------------------
// ✅ What this does (short version)

// 👉 It allows your Express app to read form data sent from HTML forms
// (application/x-www-form-urlencoded).

// Without this line, req.body will be empty when a form is submitted.

// 🔍 Break it down
// 1️⃣ express.urlencoded()

// This is a built-in Express middleware

// It parses URL-encoded data

// Commonly used for HTML form submissions








// 2️⃣ What does NOT finish without return?

// ❌ Your JavaScript function keeps running

// Express does not automatically stop execution.

// So:

// res.render(...)
// console.log("still running"); // ← this WILL run
// res.redirect(...)             // ← 💥 error

// 3️⃣ Timeline (this clears everything)
// POST /posts/create
// │
// ├─ res.render()   → HTTP response finished ✅
// │
// ├─ JS function continues ❌
// │
// ├─ res.redirect() → tries second response ❌
// │
// └─ Node throws error 💥


// --------------------------------------------------------------
// 1️⃣ res.send()
// What it does

// Sends anything (string, HTML, number, object, buffer).

// Express decides the Content-Type automatically.

// Example
// res.send('Hello World');

// res.send('<h1>Hello</h1>');

// res.send({ name: 'John' });

// Browser receives

// Text / HTML / JSON (auto-detected)

// When to use

// ✔ Simple responses
// ✔ Quick testing
// ✔ Small APIs (but usually res.json is better)

// 2️⃣ res.json()
// What it does

// Sends JSON only

// Automatically converts object → JSON

// Sets Content-Type: application/json

// Example
// res.json({ success: true, id: 5 });

// Browser receives
// {
//   "success": true,
//   "id": 5
// }

// When to use

// ✔ APIs
// ✔ AJAX / Fetch / Axios responses
// ✔ Frontend-backend communication

// 💡 res.json() is basically:

// res.send(JSON.stringify(obj))


// (but safer & cleaner)

// 3️⃣ res.render()
// What it does

// Uses a template engine (EJS, Pug, Handlebars)

// Converts template → HTML

// Sends HTML to browser

// Example (EJS)
// res.render('posts/create', {
//   error: 'Title is required'
// });

// What happens internally

// EJS file is processed

// HTML is generated

// HTML is sent to browser

// When to use

// ✔ Server-side rendered pages
// ✔ Forms with validation errors
// ✔ Traditional MVC apps

// 4️⃣ res.sendFile()
// What it does

// Sends a physical file from disk.

// No template processing.

// Example
// res.sendFile(__dirname + '/public/index.html');

// When to use

// ✔ Static HTML pages
// ✔ Downloads
// ✔ PDFs, images, reports

// ⚠️ Must use absolute path

// 🧠 Comparison Table (easy to remember)
// Method	Sends	Typical Use
// res.send()	Anything	Simple response
// res.json()	JSON	API / AJAX
// res.render()	HTML (from template)	Server-side views
// res.sendFile()	File	Static files / downloads
// 🚨 Very Important Rule (again 😄)
// res.send()
// res.render()
// res.json()
// res.sendFile()










// 1️⃣ What problem does render() solve?

// Imagine you want to send this HTML:

// <h1>Hello John</h1>
// <p>Today is 2026-01-14</p>


// But John and date change every request.

// You have two choices:

// ❌ Option A – Hardcode HTML in JS (bad)
// res.send(`<h1>Hello ${name}</h1>`);


// Messy, hard to maintain.

// ✅ Option B – Use a template file (GOOD)

// You write an HTML file with placeholders.

// That’s what res.render() is for.

// 2️⃣ What actually is “rendering”?

// Rendering = fill data into a template and produce HTML

// Think like:

// Template + Data → Final HTML

// 3️⃣ Simple EJS example (step-by-step)
// 📄 views/hello.ejs
// <h1>Hello <%= name %></h1>
// <p>Age: <%= age %></p>


// This file is NOT HTML yet
// It contains variables.

// 📄 Route
// app.get('/hello', (req, res) => {
//     res.render('hello', {
//         name: 'John',
//         age: 25
//     });
// });

// 🔄 What Express does internally

// Finds views/hello.ejs

// Replaces <%= name %> → John

// Replaces <%= age %> → 25

// Produces pure HTML

// Sends HTML to browser

// Final HTML sent:

// <h1>Hello John</h1>
// <p>Age: 25</p>


// 👉 That’s render

// 4️⃣ Does render() work without EJS?

// ❌ No template engine → ❌ res.render() won’t work

// You MUST install & configure one engine.
// -----------------------------------------------------------------------------------
// 1. A Callback Is Passed as an Argument

// A callback function is given to another function as a parameter.

// Example:

// function processData(data, callback){
//     console.log("Processing:", data);
//     callback();
// }

// function done(){
//     console.log("Finished");
// }

// processData("file", done);

// Here:

// done → callback function

// The main function receives the callback and can run it later.

// 2. A Callback Is Executed by Another Function

// The callback is not executed where it is defined.
// It is executed inside the function that receives it.

// Example:

// function task(cb){
//     console.log("Task running...");
//     cb();
// }

// task(function(){
//     console.log("Callback executed");
// });

// Execution order:

// Task running...
// Callback executed

// So the control of execution belongs to the receiving function.

// 3. Execution Happens Later (Deferred Execution)

// Callbacks are usually executed after some operation finishes.

// Common cases:

// File reading

// HTTP requests

// Database queries

// File uploads

// Example:

// setTimeout(function(){
//     console.log("Callback after 2 seconds");
// }, 2000);

// The callback runs later, not immediately.

// 4. Enables Asynchronous Programming

// Callbacks allow programs to continue running while waiting for something.

// Without callback (blocking):

// Wait → finish → continue

// With callback (non-blocking):

// Start task → continue program → callback runs when done

// This is why Node.js relies heavily on callbacks.

// 5. Often Follows the Error-First Pattern

// In Node.js the common pattern is:

// callback(error, result)

// Meaning:

// callback(null, result) → success
// callback(error) → failure

// Example:

// function calculate(a,b,cb){
//     if(b === 0){
//         cb("Division error");
//     }else{
//         cb(null, a/b);
//     }
// }
// 6. Can Be Anonymous or Named

// Callbacks can be defined inline or as a separate function.

// Anonymous callback
// setTimeout(function(){
//     console.log("Hello");
// },1000);
// Named callback
// function sayHello(){
//     console.log("Hello");
// }

// setTimeout(sayHello,1000);
// 7. Can Be Synchronous or Asynchronous

// Callbacks may run immediately or later.

// Synchronous callback:

// [1,2,3].forEach(function(n){
//     console.log(n);
// });

// Asynchronous callback:

// setTimeout(function(){
//     console.log("Later");
// },1000);
// 8. Used to Return Results from Async Operations

// When a function cannot return a value immediately, it uses a callback.

// Example:

// function getData(cb){
//     setTimeout(function(){
//         cb("data loaded");
//     },1000);
// }

// getData(function(result){
//     console.log(result);
// });
// 9. Used to Control Program Flow

// Callbacks let you decide what should happen after something finishes.

// Example:

// uploadFile(file, function(){
//     saveRecord();
// });

// So the callback defines the next step.

// How This Applies to Multer

// In Multer storage configuration:

// destination: (req, file, cb) => cb(null, uploadDir)

// Here:

// cb → callback function

// You call:

// cb(null, uploadDir)

// to tell Multer:

// Upload succeeded
// Use uploadDir as destination

// ✅ Summary – Main Characteristics of Callback Functions

// Passed as an argument to another function

// Executed by the receiving function

// Often executed later (deferred)

// Enables asynchronous programming

// Usually follows callback(error, result) pattern

// Can be anonymous or named

// May be synchronous or asynchronous

// Used to return results of async tasks

// Controls the next step in program flow

// -------------------
// 1 KB = 1024 bytes
// 1 MB = 1024 KB 

// => Multer Midleware
// app.post("/posts/:id/edit", upload.single('image'), async (req, res) => {

// app.post() accepts multiple middleware functions. The structure is:

// app.post(path, middleware1, middleware2, middleware3, handler)

// So here:

// 1️⃣ First parameter

// "/posts/:id/edit"

// → The route path

// 2️⃣ Second parameter

// upload.single('image')

// → A middleware function from multer

// 3️⃣ Third parameter

// async (req, res) => {}

// → The route handler (controller)

// What upload.single('image') actually is

// upload comes from:

// const multer = require('multer');
// const upload = multer({ storage });

// When you call:

// upload.single('image')

// Multer returns a middleware function.

// So Express really receives something like this:

// app.post(
//   "/posts/:id/edit",
//   function multerMiddleware(req, res, next) { ... },
//   async function handler(req, res) { ... }
// )
// What this middleware does

// upload.single('image') will:

// Read the multipart/form-data request

// Find the field named image

// Save the file using your multer.diskStorage

// Attach file info to:

// req.file

// Example result:

// req.file = {
//   fieldname: 'image',
//   originalname: 'photo.jpg',
//   filename: 'abc123.jpg',
//   path: 'uploads/abc123.jpg',
//   size: 24567
// }
// Execution Flow

// When a request arrives:

// Client
//    │
//    ▼
// upload.single('image')   ← multer middleware runs first
//    │
//    ▼
// async (req,res)=>{}      ← your route code runs after upload



// Yes — exactly 👍
// req.file and req.files are created/filled by Multer automatically.

// Let’s make it crystal clear 👇

// 🔧 What Multer actually does

// When this runs:

// upload.single('image')

// or

// upload.array('images', 5)

// 👉 Multer becomes a middleware in your route:

// app.post('/posts/create', upload.single('image'), async (req,res)=>{ ... })
// ⚙️ Request flow (important)
// Browser sends request (multipart/form-data)
// Express receives it
// 👉 Multer runs BEFORE your controller
// Multer:
// reads the request
// extracts files
// saves them (disk/memory)
// adds new properties to req
// THEN your route handler runs
// 🧠 So yes — Multer “updates” req

// It mutates the request object like this:

// ✅ Case 1: upload.single('image')

// Multer does:

// req.file = { ...fileInfo }

// ✔ Only ONE file
// ✔ Stored as an object

// ✅ Case 2: upload.array('images', 5)

// Multer does:

// req.files = [
//   { ...file1 },
//   { ...file2 }
// ]

// ✔ Multiple files
// ✔ Stored as an array

// ✅ Case 3 (bonus): upload.fields()
// req.files = {
//   images: [ {...}, {...} ],
//   thumbnail: [ {...} ]
// }

// ✔ Grouped by field name


// -------------------------------------------------------------------
// 1. The Cache "Shortcut" (Fast Network)
// When the network is fast and the cache is fresh, the browser is very efficient.

// It fetches the HTML for /.

// It sees the CSS/JS files and realizes it already has them.

// It often skips looking for "extra" files (like the Favicon or Chrome DevTools metadata) if the session feels stable and everything loaded instantly.

// Because no background files were requested, your middleware only ran once.

// 2. The "Double Check" (Slow Network)
// When you simulate a slow network or have a "cold" cache:

// The browser has to wait longer for the HTML to arrive.

// During that waiting period or right after a slow load, the browser's background processes (like Chrome's DevTools or the system that looks for site icons) often "wake up" and try to fetch metadata to see why things are hanging or to provide more info.

// In your slow log, we see this line:

// GET /.well-known/appspecific/com.chrome.devtools.json 404

// This specific request is the culprit. It is a second, separate hit to your server.

// Why the Middleware runs twice
// Your middleware is defined like this:

// JavaScript
// app.use((req, res, next) => {
//     console.log(res.locals); // This runs for EVERY request
//     // ...
//     next();
// });
// Because .well-known/.../com.chrome.devtools.json is not a file in your public folder and not a route you defined, it "falls through" your static middleware and hits your custom middleware, triggering the console log. Then, it finally hits the 404 handler at the bottom.
